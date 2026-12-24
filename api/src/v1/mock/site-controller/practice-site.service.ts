import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  ChannelBooking,
  PracticeSite,
  PracticeSiteBooking,
  PracticeSiteInput,
} from '@shared/contracts/channels';
import type { channel_connections } from '../../../../../shared/prisma/client';
import {
  BusinessTransaction,
  notFound,
  type StoreContext,
} from '../../../core/business';
import { newHumanCode } from '../../../core/business/secrets';
import { ChannelInboundService } from '../../business/channels/channel-inbound.service';
import {
  ChannelLinks,
  linkOf,
} from '../../business/channels/channel-links.service';
import {
  PracticeSiteAdapter,
  practiceStateOf,
  type PracticeWire,
} from './practice-site.adapter';

const MEDIA = 'お試しサイト A';
const MAX_BOOKINGS = 50;

/** #2194 «サイトから予約が来た» を画面から起こす。電文は本物と同じ入口（receive）を通す */
@Injectable()
export class PracticeSiteService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly links: ChannelLinks,
    private readonly inbound: ChannelInboundService,
    private readonly adapter: PracticeSiteAdapter,
  ) {}

  async read(store: StoreContext): Promise<PracticeSite> {
    const row = await this.connectionOf(store);
    const state = practiceStateOf(row.config);
    const [bookings, mapped] = await Promise.all([
      this.bookingsOf(row, store.permissions.has('guest:read_contact')),
      this.links.mappings(row.id),
    ]);
    const ofKind = (kind: string) =>
      [...mapped.values()]
        .filter((item) => item.kind === kind)
        .map((item) => ({
          code: item.external_id,
          name: item.external_name ?? item.external_id,
        }));
    return {
      isDown: !!state.isDown,
      bookings,
      inventory: Object.values(state.inventory ?? {}).sort((a, b) =>
        a.serviceDate < b.serviceDate ? -1 : 1,
      ),
      seatTypes: ofKind('seat_type'),
      courses: ofKind('course'),
    };
  }

  async act(store: StoreContext, input: PracticeSiteInput): Promise<void> {
    const row = await this.connectionOf(store);
    if (input.type === 'outage') {
      await this.transaction.db.$executeRaw`
        UPDATE booking.channel_connections SET config = jsonb_set(config, '{practice}',
          coalesce(config->'practice', '{}'::jsonb) || ${JSON.stringify({ isDown: input.isDown })}::jsonb)
        WHERE id = ${row.id}::uuid`;
      return;
    }
    const send = async (wire: PracticeWire): Promise<void> => {
      if (input.isLost) await this.lose(row.id, wire);
      else await this.inbound.receive(row.id, wire);
    };
    if (input.type === 'book') {
      const wire = await this.toWire(row, input);
      await send(wire);
      if (input.isSentTwice) await send(wire);
      return;
    }
    const bookings = await this.bookingsOf(row, true);
    const current = bookings.find(
      ({ externalId }) => externalId === input.externalId,
    );
    if (!current) throw notFound('NOT_FOUND');
    const revision = current.revision + 1;
    if (input.type === 'cancel') {
      await send(wireOf({ ...current, revision, status: 'cancelled' }));
      return;
    }
    const { startMs = current.startMs, partySize = current.partySize } = input;
    const childCount = Math.min(current.childCount, partySize - 1);
    const next = { ...current, startMs, partySize, childCount };
    if (input.isOutOfOrder) {
      // 途中の姿（人数だけ変えた）が、最後の姿の後から着く
      await send(wireOf({ ...next, revision: revision + 1 }));
      await send(wireOf({ ...current, revision, partySize, childCount }));
    } else {
      await send(wireOf({ ...next, revision }));
    }
  }

  /** 通知が途中で失われた。サイトの中だけで成立させる */
  private async lose(connectionId: string, wire: PracticeWire) {
    const { booking } = this.adapter.parse(wire);
    const lost = { ...booking, receivedMs: Date.now() };
    await this.transaction.db.$executeRaw`
      UPDATE booking.channel_connections SET config = jsonb_set(
        jsonb_set(config, '{practice}', '{"lost":{}}'::jsonb || coalesce(config->'practice', '{}'::jsonb)),
        ARRAY['practice', 'lost', ${booking.externalId}::text], ${JSON.stringify(lost)}::jsonb)
      WHERE id = ${connectionId}::uuid`;
  }

  private async toWire(
    row: channel_connections,
    input: Extract<PracticeSiteInput, { type: 'book' }>,
  ): Promise<PracticeWire> {
    const { courses } = await this.adapter
      .catalog(linkOf(row))
      .catch(() => ({ courses: [] }));
    const plan = courses.find(({ code }) => code === input.courseCode);
    return wireOf({
      externalId: `P-${newHumanCode(8)}`,
      revision: 1,
      status: 'booked',
      media: input.media ?? MEDIA,
      startMs: input.startMs,
      partySize: input.partySize,
      childCount: 0,
      durationMinutes: null,
      seatTypeCode: input.seatTypeCode ?? null,
      courses: plan ? [{ ...plan, quantity: input.partySize }] : [],
      guest: {
        name: input.guestName,
        phoneE164: input.phoneE164 ?? null,
        email: null,
        language: 'ja',
      },
      request: input.request ?? null,
    });
  }

  /** 相手が持っている予約と、台帳のどの予約になったか */
  private async bookingsOf(
    { id, store_id: storeId }: channel_connections,
    canReadContact: boolean,
  ): Promise<PracticeSiteBooking[]> {
    const items = (await this.adapter.held(id)).slice(0, MAX_BOOKINGS);
    const rows = await this.transaction.db.reservations.findMany({
      where: {
        store_id: storeId,
        source: 'site_controller',
        external_id: { in: items.map(({ booking }) => booking.externalId) },
      },
      select: { id: true, external_id: true },
    });
    const byExternal = new Map(rows.map((row) => [row.external_id, row.id]));
    return items.map(({ booking, storeStatus }) => ({
      ...booking,
      guest: canReadContact
        ? booking.guest
        : { ...booking.guest, phoneE164: null, email: null },
      reservationId: byExternal.get(booking.externalId) ?? null,
      storeStatus,
    }));
  }

  private async connectionOf({ storeId }: StoreContext) {
    const row = await this.links.get(storeId);
    if (row.adapter !== this.adapter.code) {
      throw notFound('CHANNEL_NOT_CONNECTED');
    }
    return row;
  }
}

const wireOf = (booking: ChannelBooking): PracticeWire => ({
  message_id: `m-${randomUUID()}`,
  reservation: {
    no: booking.externalId,
    version: booking.revision,
    state: booking.status === 'booked' ? 'OPEN' : 'CANCEL',
    site_name: booking.media,
    visit_at: new Date(booking.startMs).toISOString(),
    adults: booking.partySize - booking.childCount,
    children: booking.childCount,
    seat_code: booking.seatTypeCode,
    plans: booking.courses.map(({ code, name, quantity }) => ({
      code,
      name: name ?? code,
      count: quantity,
    })),
    customer: {
      name: booking.guest.name,
      tel: booking.guest.phoneE164,
      mail: booking.guest.email,
      lang: booking.guest.language,
    },
    memo: booking.request,
  },
});
