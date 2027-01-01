import { Injectable } from '@nestjs/common';
import {
  type ChannelBooking,
  channelBookingSchema,
  type ChannelEvent,
  type ChannelInventory,
} from '@shared/contracts/channels';
import { z } from 'zod';
import { BusinessTransaction } from '../../../core/business';
import {
  type SiteCatalog,
  SiteControllerAdapter,
  type SiteLink,
  SiteNotReached,
  type SiteStatusUpdate,
} from '../../business/channels/site-controller.adapter';

/** 相手が落ちている */
class SiteDown extends SiteNotReached {}

/** お試しの相手の電文。わざとこちらと違う形にして、直すところを 1 か所に閉じ込められているか確かめる */
const wireSchema = z.object({
  message_id: z.string().min(1).max(200),
  reservation: z.object({
    no: z.string(),
    version: z.number(),
    state: z.enum(['OPEN', 'CANCEL']),
    site_name: z.string().nullable(),
    visit_at: z.string().datetime(),
    adults: z.number().int().min(0),
    children: z.number().int().min(0),
    seat_code: z.string().nullable(),
    plans: z.array(
      z.object({ code: z.string(), name: z.string(), count: z.number() }),
    ),
    customer: z.object({
      name: z.string().nullable(),
      tel: z.string().nullable(),
      mail: z.string().nullable(),
      lang: z.string(),
    }),
    memo: z.string().nullable(),
  }),
});
export type PracticeWire = z.output<typeof wireSchema>;
/** 接続の config の中の、お試しの相手の持ち物 */
export type PracticeSiteState = {
  isDown?: boolean;
  inventory?: Record<string, ChannelInventory & { receivedMs: number }>;
  statuses?: Record<string, SiteStatusUpdate & { receivedMs?: number }>;
  /** サイトの中では成立しているが、通知が途中で失われた予約 */
  lost?: Record<string, ChannelBooking & { receivedMs: number }>;
};
export type PracticeBooking = {
  booking: ChannelBooking;
  /** 店舗の側で変わった、いまの状態 */
  storeStatus: SiteStatusUpdate['status'] | null;
};
export const practiceStateOf = (config: unknown): PracticeSiteState =>
  (config as { practice?: PracticeSiteState } | null)?.practice ?? {};

/** 台帳に無いコース。対応表で «結び付いていない» ものの扱いを試せるように */
const UNKNOWN_PLAN = { code: 'plan-x', name: '記念日のお祝いセット' };

/** #2194 お試しの相手。届いた在庫と取り消しを、接続の行に控えて画面に見せる */
@Injectable()
export class PracticeSiteAdapter extends SiteControllerAdapter {
  readonly code = 'practice';
  readonly name = 'お試しのグルメサイト';
  readonly mode = 'mock';

  constructor(private readonly transaction: BusinessTransaction) {
    super();
  }

  parse(raw: unknown): ChannelEvent {
    const { message_id: id, reservation: r } = wireSchema.parse(raw);
    return {
      id,
      booking: channelBookingSchema.parse({
        externalId: r.no,
        revision: r.version,
        status: r.state === 'OPEN' ? 'booked' : 'cancelled',
        media: r.site_name,
        startMs: Date.parse(r.visit_at),
        partySize: r.adults + r.children,
        childCount: r.children,
        seatTypeCode: r.seat_code,
        courses: r.plans.map(({ code, name, count }) => ({
          code,
          name,
          quantity: count,
        })),
        guest: {
          name: r.customer.name,
          phoneE164: r.customer.tel,
          email: r.customer.mail,
          language: r.customer.lang,
        },
        request: r.memo,
      }),
    };
  }

  async catalog(link: SiteLink): Promise<SiteCatalog> {
    await this.checkAlive(link);
    const { db } = this.transaction;
    const where = { store_id: link.storeId };
    const [seatTypes, courses] = await Promise.all([
      db.seat_types.findMany({ where, orderBy: { sort_order: 'asc' } }),
      db.courses.findMany({
        where: { ...where, is_active: true },
        orderBy: { sort_order: 'asc' },
      }),
    ]);
    return {
      seatTypes: seatTypes.map(({ name }, index) => ({
        code: `seat-${index + 1}`,
        name,
      })),
      courses: [
        ...courses.map(({ name }, index) => ({
          code: `plan-${index + 1}`,
          name,
        })),
        UNKNOWN_PLAN,
      ],
    };
  }

  async pushInventory(
    link: SiteLink,
    days: readonly ChannelInventory[],
  ): Promise<void> {
    await this.checkAlive(link);
    const receivedMs = Date.now();
    for (const day of days) {
      // 相手も、古い番号の在庫では上書きしない
      await this.transaction.db.$executeRaw`
        UPDATE booking.channel_connections SET config = jsonb_set(
          jsonb_set(config, '{practice}', '{"inventory":{}}'::jsonb || coalesce(config->'practice', '{}'::jsonb)),
          ARRAY['practice', 'inventory', ${day.serviceDate}::text], ${JSON.stringify({ ...day, receivedMs })}::jsonb)
        WHERE id = ${link.connectionId}::uuid
          AND coalesce((config#>>ARRAY['practice', 'inventory', ${day.serviceDate}::text, 'seq'])::bigint, 0) <= ${day.seq}`;
    }
  }

  async pushStatus(link: SiteLink, update: SiteStatusUpdate): Promise<void> {
    await this.checkAlive(link);
    await this.transaction.db.$executeRaw`
      UPDATE booking.channel_connections SET config = jsonb_set(
        jsonb_set(config, '{practice}', '{"statuses":{}}'::jsonb || coalesce(config->'practice', '{}'::jsonb)),
        ARRAY['practice', 'statuses', ${update.externalId}::text], ${JSON.stringify({ ...update, receivedMs: Date.now() })}::jsonb)
      WHERE id = ${link.connectionId}::uuid`;
  }

  async bookings(link: SiteLink, fromMs: number): Promise<ChannelBooking[]> {
    await this.checkAlive(link);
    const items = await this.held(link.connectionId);
    return items
      .map(({ booking, storeStatus }) =>
        storeStatus === 'cancelled' || storeStatus === 'deleted'
          ? { ...booking, status: 'cancelled' as const }
          : booking,
      )
      .filter(({ startMs }) => startMs >= fromMs);
  }

  /**
   * サイトが持っている予約。届けた通知のいちばん新しい姿に、失われた通知と、店舗から届いた変更を重ねる。
   * 新しい順
   */
  async held(connectionId: string): Promise<PracticeBooking[]> {
    const { db } = this.transaction;
    const [connection, rows] = await Promise.all([
      db.channel_connections.findUniqueOrThrow({
        where: { id: connectionId },
        select: { config: true },
      }),
      db.$queryRaw<{ payload: ChannelBooking; received_at: Date }[]>`
        SELECT DISTINCT ON (payload->>'externalId') payload, received_at FROM booking.inbound_events
        WHERE connection_id = ${connectionId}::uuid AND payload ? 'guest'
        ORDER BY payload->>'externalId', (payload->>'revision')::bigint DESC, received_at DESC`,
    ]);
    const { lost = {}, statuses = {} } = practiceStateOf(connection.config);
    const held = new Map(
      rows.map(({ payload, received_at: at }) => [
        payload.externalId,
        { booking: payload, atMs: at.getTime() },
      ]),
    );
    for (const { receivedMs, ...booking } of Object.values(lost)) {
      const arrived = held.get(booking.externalId);
      if (arrived && arrived.booking.revision >= booking.revision) continue;
      held.set(booking.externalId, { booking, atMs: receivedMs });
    }
    return [...held.values()]
      .sort((a, b) => b.atMs - a.atMs)
      .map(({ booking, atMs }) => {
        const change = statuses[booking.externalId];
        const isNewer = !!change && (change.receivedMs ?? 0) >= atMs;
        return {
          booking: isNewer
            ? {
                ...booking,
                startMs: change.startMs,
                partySize: change.partySize,
                childCount: Math.min(booking.childCount, change.partySize),
              }
            : booking,
          storeStatus: change?.status ?? null,
        };
      });
  }

  private async checkAlive({ connectionId }: SiteLink): Promise<void> {
    const row = await this.transaction.db.channel_connections.findUnique({
      where: { id: connectionId },
      select: { config: true },
    });
    if (practiceStateOf(row?.config).isDown) throw new SiteDown();
  }
}
