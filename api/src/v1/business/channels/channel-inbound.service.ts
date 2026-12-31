import { Injectable, type OnModuleInit } from '@nestjs/common';
import type {
  ChannelBooking,
  ChannelEvent,
  ChannelEventReason,
  ChannelEventResult,
} from '@shared/contracts/channels';
import type {
  LedgerCommand,
  ReservationChanges,
} from '@shared/domain/ledger/commands';
import { toServiceTime } from '@shared/domain/serviceDate';
import { cutText } from '@shared/domain/storableText';
import type {
  channel_connections,
  inbound_events,
  reservations,
} from '../../../../../shared/prisma/client';
import {
  badRequest,
  BusinessTransaction,
  notFound,
  type Tx,
} from '../../../core/business';
import { contentHash, uuidFrom } from '../../../core/business/content-hash';
import { newHumanCode } from '../../../core/business/secrets';
import {
  enqueueOutbox,
  LedgerWriter,
  type LedgerWriteResult,
  OutboxRegistry,
} from '../../../core/ledger';
import { ChannelLinks, type Mapped, mappingKey } from './channel-links.service';

const INBOUND = 'channel.inbound';
const MINUTE = 60_000;
/** 1 通で要る操作は多くて 2 つ（戻す → 直す）。同時に届いたときの読み直しを足しても、これで足りる */
const MAX_STEPS = 6;

export type ChannelReceipt = {
  result: ChannelEventResult;
  reason: ChannelEventReason | null;
};
/** 台帳への操作 1 つと、それを当てる日を決める時刻。または、もう要る操作が無いときの結果 */
type Step = { command: LedgerCommand; atMs: number } | ChannelReceipt;
/** 書く直前に、もっと新しい姿が届いた。または、同じ通知を別の処理が反映した */
class Superseded extends Error {}

/**
 * #2194 サイトから届いた予約を台帳に入れる。
 *
 * 【設計】1 通は差分ではなく «その時点の姿»。台帳のいまの姿と比べて、足りない操作だけを当てる。
 * 同じ通知が 2 回来ても・順番が入れ替わっても・途中で落ちて送り直しても、最後の姿は同じになる。
 * 店が直した項目は、サイトの側で変わったときだけ上書きする（電話で聞いた内容を消さない）。
 *
 * #2359 «サイトの側で変わったか» は、前に届いた姿と比べて決める。そのため、
 * - 台帳への書き込みと «反映済み» の記録は、同じトランザクションで確定する
 * - 同じ予約の «届いた» と «反映済み» の確定は、1 つずつ行う。次の通知が届いた後に、前の姿は確定しない
 * - 確定しなかった姿とも比べる。2 名 → 1 名 → 2 名の 1 名を飛ばすと、変わっていないように見える
 */
@Injectable()
export class ChannelInboundService implements OnModuleInit {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly links: ChannelLinks,
    private readonly writer: LedgerWriter,
    private readonly outbox: OutboxRegistry,
  ) {}

  onModuleInit(): void {
    this.outbox.handle(INBOUND, async ({ payload }) => {
      await this.process(String(payload.id));
    });
  }

  /** 相手から届いた 1 通。控えてから台帳に入れるので、途中で落ちても失わない */
  async receive(connectionId: string, raw: unknown): Promise<ChannelReceipt> {
    const { db } = this.transaction;
    const connection = await db.channel_connections.findUnique({
      where: { id: connectionId },
    });
    if (!connection || connection.status === 'disconnected') {
      throw notFound('CHANNEL_NOT_CONNECTED');
    }
    let event;
    try {
      event = this.links.adapterOf(connection).parse(raw);
    } catch {
      await this.links.noteFailure(connectionId, 'unreadable');
      await this.report(connection, null, 'channel_unreadable');
      throw badRequest('VALIDATION_ERROR');
    }
    return this.take(connection, event);
  }

  /** 共通の形になった 1 通。照合で見つけた «届かなかった通知» も、ここから同じ道を通す */
  async take(
    connection: channel_connections,
    { id, booking }: ChannelEvent,
  ): Promise<ChannelReceipt> {
    const connectionId = connection.id;
    const row = await this.transaction.run(async (tx) => {
      await lockBooking(tx, connectionId, booking);
      const [inserted] = await tx.inbound_events.createManyAndReturn({
        data: [
          {
            connection_id: connectionId,
            event_id: id,
            topic: `booking.${booking.status}`,
            payload: booking,
          },
        ],
        skipDuplicates: true,
        select: { id: true },
      });
      if (!inserted) return null;
      await enqueueOutbox(tx, connection.store_id, [
        {
          topic: INBOUND,
          connectionId,
          payload: { id: inserted.id },
          // この後すぐ自分で入れる。落ちたときの控え
          notBefore: new Date(Date.now() + MINUTE),
        },
      ]);
      return inserted;
    });
    if (!row) return { result: 'ignored', reason: 'duplicate' };
    return this.process(row.id);
  }

  async process(id: string): Promise<ChannelReceipt> {
    const row = await this.transaction.db.inbound_events.findUnique({
      where: { id },
      include: { channel_connections: true },
    });
    if (row?.status !== 'received') {
      return { result: 'ignored', reason: 'duplicate' };
    }
    const connection = row.channel_connections;
    const receipt = await this.settle(row, await this.apply(connection, row));
    await this.links.noteSuccess(connection);
    return receipt;
  }

  /** 台帳に書くものが無かった通知も、新しい通知が届いていないと確かめてから «反映済み» にする */
  private settle(
    row: inbound_events,
    receipt: ChannelReceipt,
  ): Promise<ChannelReceipt> {
    return this.transaction.run(async (tx) => {
      await lockBooking(tx, row.connection_id, bookingOf(row));
      const isLate =
        receipt.result === 'processed' && (await this.isOld(tx, row));
      const settled = isLate ? OLDER : receipt;
      return (await this.record(tx, row.id, settled)) ? settled : receipt;
    });
  }

  /** 結果を残す。台帳と一緒に «反映済み» と記録したものは変えず、false を返す */
  private async record(
    tx: Tx,
    id: string,
    { result, reason }: ChannelReceipt,
  ): Promise<boolean> {
    const { count } = await tx.inbound_events.updateMany({
      where: { id, status: 'received' },
      data: { status: result, error: reason, processed_at: new Date() },
    });
    return count > 0;
  }

  private async apply(
    connection: channel_connections,
    row: inbound_events,
  ): Promise<ChannelReceipt> {
    const next = bookingOf(row);
    const { storeId, adapter } = {
      storeId: connection.store_id,
      adapter: this.links.adapterOf(connection),
    };
    await this.noteCodes(connection, next);
    const mapped = await this.links.mappings(connection.id);
    const { timezone, day_end_hour: dayEndHour } = await this.clockOf(storeId);
    const serviceDateOf = (ms: number) =>
      toServiceTime(new Date(ms), timezone, dayEndHour).serviceDate;
    for (let index = 0; index < MAX_STEPS; index++) {
      if (await this.isOld(this.transaction.db, row)) return OLDER;
      const step = await this.nextStep(connection, row, next, mapped);
      if ('result' in step) return step;
      const { command, atMs } = step;
      const serviceDate = serviceDateOf(atMs);
      // 取り消しを戻した後には、内容の変更が残っていることがある
      const isLast =
        command.type !== 'reservation.action' || command.action !== 'restore';
      let result: LedgerWriteResult;
      try {
        result = await this.writer.write({
          storeId,
          // 店が日を動かした後は、同じ操作でも別の日に当てる
          mutationId: uuidFrom(row.id, contentHash([serviceDate, command])),
          serviceDate,
          command,
          channel: 'media',
          actor: {
            kind: 'media',
            connectionId: connection.id,
            name: next.media ?? adapter.name,
          },
          alongside: async (tx) => {
            await lockBooking(tx, connection.id, next);
            if (await this.isOld(tx, row)) throw new Superseded();
            // 同じ通知を別の処理が先に反映していたら、その後の店の修正に重ねて書かない
            const isMine =
              !isLast || (await this.record(tx, row.id, PROCESSED));
            if (!isMine) throw new Superseded();
          },
        });
      } catch (error) {
        if (error instanceof Superseded) return OLDER;
        throw error;
      }
      // 操作を決めてから書くまでに、台帳が変わった。同じ日で 2 回目なら、読み直しても変わらない
      const isRace =
        result.code === 'already_exists' ||
        (result.code === 'wrong_service_date' && !result.isRepeat);
      if (result.outcome === 'rejected' && !isRace) {
        await this.report(connection, next, 'channel_rejected', result.code);
        return { result: 'failed', reason: 'rejected_by_ledger' };
      }
      // 台帳がそのまま入れなかったとき（来店の後に届いた取り消し）も、食い違いは台帳が受信箱に出している
      if (isLast && !isRace) return PROCESSED;
    }
    throw new Error('CHANNEL_NOT_SETTLED');
  }

  /** 台帳のいまの姿と比べて、次に要る操作。無ければ結果 */
  private async nextStep(
    connection: channel_connections,
    row: inbound_events,
    next: ChannelBooking,
    mapped: Mapped,
  ): Promise<Step> {
    const { db } = this.transaction;
    const target = await db.reservations.findFirst({
      where: {
        store_id: connection.store_id,
        source: 'site_controller',
        external_id: next.externalId,
      },
      include: { reservation_courses: true },
    });
    const wish = wishOf(next, mapped);
    if (!target) {
      if (next.status === 'cancelled') {
        return { result: 'ignored', reason: 'unknown_booking' };
      }
      const { startMs, partySize, childCount, seatTypeId, courses } = wish;
      const command: LedgerCommand = {
        type: 'reservation.create',
        id: uuidFrom('channel', connection.id, next.externalId),
        code: newHumanCode(6),
        source: 'site_controller',
        externalId: next.externalId,
        sourceMedia: next.media,
        startMs,
        partySize,
        childCount,
        durationMinutes: next.durationMinutes,
        seatTypeId,
        courses,
        details: detailsOf(wish),
      };
      return { command, atMs: startMs };
    }
    const { id, status } = target;
    // 日時を動かさない操作は、予約がいまある日の台帳に当てる。サイトの日とは違うことがある
    const atMs = target.start_at.getTime();
    if (next.status === 'cancelled') {
      return status === 'cancelled'
        ? PROCESSED
        : {
            command: {
              type: 'reservation.action',
              id,
              action: 'cancel',
              cancelledBy: 'media',
            },
            atMs,
          };
    }
    if (status === 'cancelled') {
      // 店が取り消した予約は、サイトの «まだある» で生き返らせない。取り消しは channel.status で伝わる
      return target.cancelled_by === 'media'
        ? {
            command: { type: 'reservation.action', id, action: 'restore' },
            atMs,
          }
        : { result: 'ignored', reason: 'already_cancelled' };
    }
    const earlier = await this.earlierOf(row);
    const changes = changesOf(
      earlier.map((booking) => wishOf(booking, mapped)),
      wish,
      target,
    );
    if (!changes) return PROCESSED;
    return {
      command: { type: 'reservation.update', id, changes },
      atMs: changes.startMs ?? atMs,
    };
  }

  /** もっと新しい姿が、もう届いているか */
  private async isOld(db: Tx, row: inbound_events): Promise<boolean> {
    const { externalId, revision } = bookingOf(row);
    const [found] = await db.$queryRaw<{ id: string }[]>`
      SELECT id FROM booking.inbound_events
      WHERE connection_id = ${row.connection_id}::uuid AND id <> ${row.id}::uuid
        AND payload->>'externalId' = ${externalId} AND (payload->>'revision')::bigint > ${revision}::bigint
      LIMIT 1`;
    return !!found;
  }

  /** 最後に台帳へ入れた姿と、その後に届いて、入れる前に次が届いた姿。1 つも入れていなければ空 */
  private async earlierOf(row: inbound_events): Promise<ChannelBooking[]> {
    const { externalId, revision } = bookingOf(row);
    const found = await this.transaction.db.$queryRaw<
      { payload: ChannelBooking; status: string }[]
    >`
      SELECT payload, status FROM booking.inbound_events
      WHERE connection_id = ${row.connection_id}::uuid AND id <> ${row.id}::uuid
        AND (status IN ('processed', 'received') OR error = ${OLDER.reason})
        AND payload->>'externalId' = ${externalId} AND (payload->>'revision')::bigint <= ${revision}::bigint
        AND payload->>'status' = 'booked' AND payload ? 'guest'
      ORDER BY (payload->>'revision')::bigint DESC, received_at DESC`;
    const last = found.findIndex(({ status }) => status === 'processed');
    return found.slice(0, last + 1).map(({ payload }) => payload);
  }

  /** 初めて見る席の種類・コースを対応表へ。名前が同じなら結び付く */
  private async noteCodes(
    connection: channel_connections,
    { seatTypeCode, courses }: ChannelBooking,
  ): Promise<void> {
    const known = await this.links.mappings(connection.id);
    const isNew = (kind: 'seat_type' | 'course', code: string) =>
      !known.has(mappingKey(kind, code));
    const catalog = {
      seatTypes:
        seatTypeCode && isNew('seat_type', seatTypeCode)
          ? [{ code: seatTypeCode, name: seatTypeCode }]
          : [],
      courses: courses
        .filter(({ code }) => isNew('course', code))
        .map(({ code, name }) => ({ code, name: name ?? code })),
    };
    if (catalog.seatTypes.length + catalog.courses.length === 0) return;
    await this.links.saveCatalog(
      { connectionId: connection.id, storeId: connection.store_id },
      catalog,
    );
  }

  private async clockOf(storeId: string) {
    const row = await this.transaction.db.stores.findUniqueOrThrow({
      where: { id: storeId },
      select: {
        timezone: true,
        store_settings: { select: { day_end_hour: true } },
      },
    });
    return {
      timezone: row.timezone,
      day_end_hour: row.store_settings!.day_end_hour,
    };
  }

  /** 台帳に入れられなかった 1 通を、店の人に見せる。だれの予約かはサイトの予約番号で探してもらう */
  private async report(
    { id, store_id: storeId }: channel_connections,
    booking: ChannelBooking | null,
    code: 'channel_rejected' | 'channel_unreadable',
    reason: string | null = null,
  ): Promise<void> {
    const seq = await this.transaction.run(async (tx) => {
      const open = await tx.inbox_items.findMany({
        where: { store_id: storeId, status: 'open', kind: 'correction' },
        select: { payload: true },
      });
      const externalId = booking?.externalId ?? null;
      const isKnown = open.some(({ payload }) => {
        const item = payload as Record<string, unknown>;
        return (
          item.code === code &&
          item.connectionId === id &&
          item.externalId === externalId
        );
      });
      if (isKnown) return null;
      return this.writer.addInboxItem(tx, storeId, {
        kind: 'correction',
        payload: {
          code,
          connectionId: id,
          externalId,
          reason,
          ...(booking && {
            media: booking.media,
            startMs: booking.startMs,
            partySize: booking.partySize,
            isCancelled: booking.status === 'cancelled',
          }),
        },
      });
    });
    if (seq !== null) this.writer.announce(storeId, seq);
  }
}

const PROCESSED: ChannelReceipt = { result: 'processed', reason: null };
const OLDER: ChannelReceipt = { result: 'ignored', reason: 'older_revision' };
const bookingOf = ({ payload }: inbound_events) =>
  payload as unknown as ChannelBooking;

/** ⚠️ 店の行（lockStore）より後に取る。これを持ったまま店の行を待つと、台帳の書き込みと互いに待ち続ける */
const lockBooking = (
  tx: Tx,
  connectionId: string,
  { externalId }: ChannelBooking,
) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`channel:${connectionId}:${externalId}`}, 0))`;

/** サイトの 1 通を、台帳の言葉に直したもの */
type Wish = ReturnType<typeof wishOf>;
function wishOf(booking: ChannelBooking, mapped: Mapped) {
  const find = (kind: 'seat_type' | 'course', code: string) =>
    mapped.get(mappingKey(kind, code));
  const seatType = booking.seatTypeCode
    ? find('seat_type', booking.seatTypeCode)
    : undefined;
  const courses = new Map<string, number>();
  // 結び付いていないものは捨てずに、要望の欄で店の人に見せる
  const unknown: string[] = [];
  if (seatType && !seatType.internal_id) {
    unknown.push(`席: ${seatType.external_name ?? seatType.external_id}`);
  }
  for (const { code, name, quantity } of booking.courses) {
    const id = find('course', code)?.internal_id;
    if (id) courses.set(id, (courses.get(id) ?? 0) + quantity);
    else unknown.push(`コース: ${name ?? code} ×${quantity}`);
  }
  const { guest } = booking;
  return {
    startMs: booking.startMs,
    partySize: booking.partySize,
    childCount: Math.min(booking.childCount, booking.partySize),
    durationMinutes: booking.durationMinutes ?? undefined,
    seatTypeId: seatType?.internal_id ?? null,
    courses: [...courses]
      .map(([courseId, quantity]) => ({ courseId, quantity }))
      .sort((a, b) => (a.courseId < b.courseId ? -1 : 1)),
    guestName: guest.name,
    guestPhoneE164: guest.phoneE164,
    guestEmail: guest.email,
    guestLanguage: guest.language,
    guestRequest:
      cutText([booking.request, ...unknown].filter(Boolean).join('\n'), 2000) ||
      null,
  };
}
const detailsOf = (wish: Wish) => ({
  guestName: wish.guestName,
  guestPhoneE164: wish.guestPhoneE164,
  guestEmail: wish.guestEmail,
  guestLanguage: wish.guestLanguage,
  guestRequest: wish.guestRequest,
});

/** サイトの側で変わった項目のうち、台帳とまだ違うもの */
function changesOf(
  earlier: Wish[],
  next: Wish,
  row: reservations & {
    reservation_courses: { course_id: string | null; quantity: number }[];
  },
): ReservationChanges | null {
  const current: Wish = {
    startMs: row.start_at.getTime(),
    partySize: row.party_size,
    childCount: row.child_count,
    durationMinutes: next.durationMinutes && lengthOf(row),
    seatTypeId: row.seat_type_id,
    courses: row.reservation_courses
      .flatMap(({ course_id: courseId, quantity }) =>
        courseId ? [{ courseId, quantity }] : [],
      )
      .sort((a, b) => (a.courseId < b.courseId ? -1 : 1)),
    guestName: row.guest_name,
    guestPhoneE164: row.guest_phone_e164,
    guestEmail: row.guest_email,
    guestLanguage: row.guest_language,
    guestRequest: row.guest_request,
  };
  const isSame = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  const changed = (Object.keys(next) as (keyof Wish)[]).filter(
    (key) =>
      next[key] !== undefined &&
      !isSame(next[key], current[key]) &&
      !(earlier.length && earlier.every((it) => isSame(next[key], it[key]))),
  );
  return changed.length === 0
    ? null
    : Object.fromEntries(changed.map((key) => [key, next[key]]));
}
const lengthOf = (row: reservations) =>
  Math.round((row.end_at.getTime() - row.start_at.getTime()) / MINUTE);
