import { randomUUID } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import type {
  ChannelBooking,
  ChannelEvent,
  ChannelEventReason,
  ChannelEventResult,
} from '@shared/contracts/channels';
import {
  type LedgerCommand,
  type ReservationChanges,
  targetReservationId,
} from '@shared/domain/ledger/commands';
import { reconcile, reconcileAll } from '@shared/domain/ledger/merge';
import { isFromMedia } from '@shared/domain/ledger/select';
import {
  isOccupying,
  type ReservationStatus,
} from '@shared/domain/reservationStatus';
import { toServiceTime } from '@shared/domain/serviceDate';
import type {
  channel_connections,
  inbound_events,
} from '../../../../../shared/prisma/client';
import {
  badRequest,
  BusinessTransaction,
  notFound,
  type Tx,
} from '../../../core/business';
import { uuidFrom } from '../../../core/business/content-hash';
import { newHumanCode } from '../../../core/business/secrets';
import {
  enqueueOutbox,
  LedgerRepository,
  LedgerWriter,
  type LedgerWritten,
  type OutboxEntry,
  OutboxRegistry,
} from '../../../core/ledger';
import {
  changesOf,
  detailsOf,
  isOver,
  type Notice,
  type Sent,
  wishOf,
  type Written,
} from './channel-changes';
import {
  bookingIdOf,
  ChannelLinks,
  isSameSite,
  mappingKey,
  siteOf,
} from './channel-links.service';

export const INBOUND = 'channel.inbound';
/** 照合の一覧で見つけた «届かなかった通知» の番号の頭。サイトの通知の番号と分ける */
export const LISTED = 'check:';
const MINUTE = 60_000;
/** 1 通で要る操作は多くて 2 つ（戻す → 直す）。同時に届いたときの読み直しを足しても、これで足りる */
const MAX_STEPS = 6;

export type ChannelReceipt = {
  result: ChannelEventResult;
  reason: ChannelEventReason | null;
};
/** 台帳への操作 1 つ */
type Operation = {
  command: LedgerCommand;
  /** 当てる日を決める時刻 */
  atMs: number;
  /** 台帳に入れる姿。この通知より新しい姿が先に入っていれば（isOld）、その新しい姿 */
  booking: ChannelBooking;
  isOld: boolean;
  /** 決めたときの予約の版。これから作る予約は null */
  lockNo: number | null;
};
/** 次に要る操作。または、もう要る操作が無いときの結果 */
type Step = Operation | ChannelReceipt;
/** サイトから届いた姿 1 つ。`at` は `Notice` と同じ（マイクロ秒） */
type Seen = Omit<Notice, 'wish'> & {
  id: string;
  status: ChannelEventResult;
  booking: ChannelBooking;
};

/**
 * #2194 サイトから届いた予約を台帳に入れる。
 *
 * 【設計】1 通は差分ではなく «その時点の姿»。台帳のいまの姿と比べて、足りない操作だけを当てる。
 * 同じ通知が 2 回来ても・順番が入れ替わっても・途中で落ちて送り直しても、最後の姿は同じになる。
 * 店が直した項目は、サイトの側で変わったときだけ上書きする（電話で聞いた内容を消さない）。
 *
 * #2359 同じ予約の «届いた» と «反映済み» の確定は、予約ごとのロックで 1 つずつ行う。
 * 台帳への書き込みと «反映済み» の記録は、同じトランザクションで確定する。
 *
 * #2366 何を書くかは、店の行のロックの中で決める。ロックの前に決めると、書くまでの間に店が直した内容・
 * 動かした日・取り消しを見落とす。«店が直した» は予約の履歴から、«客がサイトで変えた» は届いた通知と
 * サイトへ送った店の変更の記録から読む（`channel-changes.ts`）。
 */
@Injectable()
export class ChannelInboundService implements OnModuleInit {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly links: ChannelLinks,
    private readonly ledger: LedgerRepository,
    private readonly writer: LedgerWriter,
    private readonly outbox: OutboxRegistry,
  ) {}

  onModuleInit(): void {
    this.outbox.handle(INBOUND, async ({ payload }) => {
      await this.process(String(payload.id));
    });
    this.outbox.plan((written, tx) => this.planRestored(written, tx));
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
      const seq = await this.transaction.run((tx) =>
        this.report(tx, connection, null, 'channel_unreadable'),
      );
      if (seq !== null) this.writer.announce(connection.store_id, seq);
      throw badRequest('VALIDATION_ERROR');
    }
    return this.take(connection, event);
  }

  /**
   * 共通の形になった 1 通。照合で見つけた «届かなかった通知» も、ここから同じ道を通す。
   * そのときは、サイトに一覧を頼んだ時刻（DB の時計）を `listedAt` に渡す。取り込むまでの間に届いた店の変更は、
   * 一覧に載っていないことがある。控えた時刻の姿とみなすと、客が元に戻したことになる
   */
  async take(
    connection: channel_connections,
    { id, booking }: ChannelEvent,
    listedAt: string | null = null,
  ): Promise<ChannelReceipt> {
    const row = await this.transaction.run(async (tx) => {
      await lockBooking(tx, connection, booking);
      // 控えた時刻は、履歴の時刻と比べる。トランザクションの始まりではなく、順番が来た時刻を残す
      const [inserted] = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO booking.inbound_events (connection_id, event_id, topic, payload, received_at)
        VALUES (${connection.id}::uuid, ${id}, ${`booking.${booking.status}`}, ${JSON.stringify(booking)}::jsonb,
          COALESCE(${listedAt}::timestamptz, clock_timestamp()))
        ON CONFLICT (connection_id, event_id) DO NOTHING
        RETURNING id`;
      if (!inserted) return null;
      // 後の通知は、この通知の席・コースとも比べる。反映の前に止まっても、対応表には残す
      await this.noteCodes(tx, connection, booking);
      await enqueueOutbox(tx, connection.store_id, [
        {
          topic: INBOUND,
          connectionId: connection.id,
          payload: { id: inserted.id },
          // この後すぐ自分で入れる。落ちたときの控え
          notBefore: new Date(Date.now() + MINUTE),
        },
      ]);
      return inserted;
    });
    if (!row) return DUPLICATE;
    return this.process(row.id);
  }

  /**
   * 控えたまま台帳に入っていない通知を、いま入れる。入らなければ例外。つなぎ直す前の接続で届いたものも入れる。
   * サイトへ予約の内容を送る前に呼ぶ（変更前の日時・人数を送らない）
   */
  async catchUp(connectionId: string, externalId: string): Promise<void> {
    const { db } = this.transaction;
    const connection = await db.channel_connections.findUnique({
      where: { id: connectionId },
    });
    if (!connection) return;
    const seen = await this.seenOf(db, connection, externalId);
    for (const { id, status } of seen.reverse()) {
      if (status === 'received') await this.process(id);
    }
  }

  /**
   * 客がサイトで変えた日時・人数・取り消しのうち、台帳に入っていないものがあるか（入れられなかった・断られた）。
   * あるときに店の変更を送り直すと、それを消してしまう。店がその項目を後から直していれば、店の値が新しい。
   * 店が取り消した予約には無いとみなす（取り消しは、サイトの変更を消さずに送り直せる）
   */
  async isBehind(
    connection: channel_connections,
    reservationId: string,
  ): Promise<boolean> {
    const { db } = this.transaction;
    const target = await db.reservations.findUnique({
      where: { id: reservationId },
      include: { reservation_courses: true },
    });
    if (!target?.external_id) return false;
    const seen = await this.seenOf(db, connection, target.external_id);
    const [latest] = seen;
    if (latest?.booking.status === 'cancelled') {
      return !isOver(target.status) && latest.status !== 'processed';
    }
    if (!latest || !isReadable(latest)) return false;
    if (isOver(target.status)) return target.cancelled_by === 'media';
    const changes = await this.changesFrom(db, connection, target, seen);
    return changes?.startMs !== undefined || changes?.partySize !== undefined;
  }

  async process(id: string): Promise<ChannelReceipt> {
    const row = await this.transaction.db.inbound_events.findUnique({
      where: { id },
      include: { channel_connections: true },
    });
    if (row?.status !== 'received') return DUPLICATE;
    const connection = row.channel_connections;
    const receipt = await this.apply(connection, row);
    await this.links.noteSuccess(connection);
    return receipt;
  }

  private async apply(
    connection: channel_connections,
    row: inbound_events,
  ): Promise<ChannelReceipt> {
    const { timezone, day_end_hour: dayEndHour } = await this.clockOf(
      connection.store_id,
    );
    const dateOf = ({ atMs }: Operation) =>
      toServiceTime(new Date(atMs), timezone, dayEndHour).serviceDate;
    for (let index = 0; index < MAX_STEPS; index++) {
      const step = await this.nextStep(this.transaction.db, connection, row);
      const receipt =
        'command' in step
          ? await this.write(connection, row, step, dateOf)
          : await this.settle(connection, row);
      if (receipt) return receipt;
    }
    throw new Error('CHANNEL_NOT_SETTLED');
  }

  /**
   * 操作を 1 つ台帳に書き、最後の操作なら一緒に結果を記録する。
   * 続きの操作があるとき・書くまでの間に台帳が変わって何も書かなかったときは null
   */
  private async write(
    connection: channel_connections,
    row: inbound_events,
    planned: Operation,
    dateOf: (operation: Operation) => string,
  ): Promise<ChannelReceipt | null> {
    const serviceDate = dateOf(planned);
    const applied: {
      receipt: ChannelReceipt | null;
      lockNo: Operation['lockNo'];
    } = { receipt: null, lockNo: planned.lockNo };
    const result = await this.writer.write({
      storeId: connection.store_id,
      // 済んだかどうかは、通知の行の記録で見分ける
      mutationId: randomUUID(),
      serviceDate,
      command: planned.command,
      channel: 'media',
      actor: {
        kind: 'media',
        connectionId: connection.id,
        name: planned.booking.media ?? this.links.adapterOf(connection).name,
      },
      judge: async (tx, state, ctx) => {
        // 行き詰まりでやり直しになると、もう一度ここへ来る
        applied.receipt = null;
        await lockBooking(tx, connection, bookingOf(row));
        const step = await this.nextStep(tx, connection, row);
        const isPlanned =
          'command' in step &&
          step.command.type === planned.command.type &&
          targetReservationId(step.command) ===
            targetReservationId(planned.command) &&
          dateOf(step) === serviceDate;
        // 読み込んだ日や予約が違う。何も書かずに、決め直す
        if (!isPlanned) return reconcileAll(state, [], ctx);
        applied.lockNo = step.lockNo;
        const reconciled = reconcile(state, step.command, ctx);
        // 取り消しを戻した後には、内容の変更が残っていることがある
        const isLast =
          step.command.type !== 'reservation.action' ||
          step.command.action !== 'restore';
        // 終わった予約の日時・人数は変えず、受信箱で知らせている。«反映済み» にはしない
        const isKept = reconciled.code === 'changed_after_end';
        if (isLast)
          applied.receipt = receiptOf(step, isKept ? REFUSED : PROCESSED);
        return reconciled;
      },
      alongside: async (tx) => {
        if (applied.receipt) await this.record(tx, row.id, applied.receipt);
      },
    });
    if (result.outcome !== 'rejected') return applied.receipt;
    // 予約を作る直前に、別の通知が作った
    if (result.code === 'already_exists') return null;
    return this.refuse(connection, row, result.code, applied.lockNo);
  }

  /** 書くものが無い通知の結果を残す。決めてから記録するまでの間に、書くものができていれば null */
  private settle(
    connection: channel_connections,
    row: inbound_events,
  ): Promise<ChannelReceipt | null> {
    return this.transaction.run(async (tx) => {
      const step = await this.lockedStep(tx, connection, row);
      if ('command' in step) return null;
      await this.record(tx, row.id, step);
      return step;
    });
  }

  /**
   * 台帳が受け付けなかった。結果の記録と受信箱の知らせを、一緒に残す。
   * 断られた後に予約が変わっていれば、もう受け付けられるかもしれないので null（決め直す）
   */
  private async refuse(
    connection: channel_connections,
    row: inbound_events,
    code: string,
    lockNo: Operation['lockNo'],
  ): Promise<ChannelReceipt | null> {
    const { receipt, seq } = await this.transaction.run(async (tx) => {
      const step = await this.lockedStep(tx, connection, row);
      if (!('command' in step) || step.lockNo !== lockNo) {
        return { receipt: null, seq: null };
      }
      const receipt = receiptOf(step, REFUSED);
      await this.record(tx, row.id, receipt);
      const { booking } = step;
      return {
        receipt,
        seq: await this.report(
          tx,
          connection,
          booking,
          'channel_rejected',
          code,
        ),
      };
    });
    if (seq !== null) this.writer.announce(connection.store_id, seq);
    return receipt;
  }

  private async lockedStep(
    tx: Tx,
    connection: channel_connections,
    row: inbound_events,
  ): Promise<Step> {
    await this.ledger.lockStore(tx, connection.store_id);
    await lockBooking(tx, connection, bookingOf(row));
    return this.nextStep(tx, connection, row);
  }

  private async record(
    tx: Tx,
    id: string,
    { result, reason }: ChannelReceipt,
  ): Promise<void> {
    await tx.inbound_events.updateMany({
      where: { id, status: 'received' },
      data: { status: result, error: reason, processed_at: new Date() },
    });
  }

  /** 台帳のいまの姿と比べて、次に要る操作。無ければ結果 */
  private async nextStep(
    db: Tx,
    connection: channel_connections,
    row: inbound_events,
  ): Promise<Step> {
    const { externalId, revision } = bookingOf(row);
    const seen = await this.seenOf(db, connection, externalId);
    if (seen.find(({ id }) => id === row.id)?.status !== 'received') {
      return DUPLICATE;
    }
    const [latest] = seen;
    const { booking } = latest;
    const isOld = booking.revision > revision;
    // 新しい姿が先に台帳に入っていたら、この通知で «途中で変わっていた» と分かるので、その姿で決め直す。
    // まだ入っていなければ、新しい通知の処理が、この通知の内容も見て決める
    if (isOld && !(latest.status === 'processed' && isReadable(latest))) {
      return OLDER;
    }
    const target = await db.reservations.findFirst({
      where: {
        store_id: connection.store_id,
        source: 'site_controller',
        external_id: externalId,
      },
      include: { reservation_courses: true },
    });
    if (!target) {
      if (isOld) return OLDER;
      if (booking.status === 'cancelled') {
        return { result: 'ignored', reason: 'unknown_booking' };
      }
      const wish = wishOf(
        booking,
        await this.links.allMappings(connection, db),
      );
      const { startMs, partySize, childCount, seatTypeId, courses } = wish;
      const command: LedgerCommand = {
        type: 'reservation.create',
        id: bookingIdOf(connection.id, externalId),
        code: newHumanCode(6),
        source: 'site_controller',
        externalId,
        sourceMedia: booking.media,
        startMs,
        partySize,
        childCount,
        durationMinutes: booking.durationMinutes,
        seatTypeId,
        courses,
        details: detailsOf(wish),
      };
      return { command, atMs: startMs, booking, isOld, lockNo: null };
    }
    const { id, status, lock_no: lockNo } = target;
    // 日時を動かさない操作は、予約がいまある日の台帳に当てる。サイトの日とは違うことがある
    const atMs = target.start_at.getTime();
    if (booking.status === 'cancelled') {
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
            booking,
            isOld,
            lockNo,
          };
    }
    if (status === 'cancelled') {
      // 店が取り消した予約は、サイトの «まだある» で生き返らせない。取り消しは channel.status で伝わる。
      // 古い通知も、店が取り消しを戻したら «途中で変わっていた» と数えるので、同じように控える
      if (target.cancelled_by !== 'media') return HELD;
      if (isOld) return OLDER;
      return {
        command: { type: 'reservation.action', id, action: 'restore' },
        atMs,
        booking,
        isOld,
        lockNo,
      };
    }
    // 終わった予約の日時・人数は変わらない。一度知らせた内容を、次の通知でまた受信箱に出さない
    const told = isOccupying(status as ReservationStatus)
      ? undefined
      : seen.find((item) => TOLD.has(item.status) && isReadable(item));
    const changes = await this.changesFrom(
      db,
      connection,
      target,
      seen,
      told?.at,
    );
    if (!changes) return isOld ? OLDER : PROCESSED;
    return {
      command: { type: 'reservation.update', id, changes },
      atMs: changes.startMs ?? atMs,
      booking,
      isOld,
      lockNo,
    };
  }

  /** 客がサイトで変えた項目のうち、台帳とまだ違うもの */
  private async changesFrom(
    db: Tx,
    connection: channel_connections,
    target: Parameters<typeof changesOf>[2],
    seen: readonly Seen[],
    toldAt?: number,
  ): Promise<ReservationChanges | null> {
    const mapped = await this.links.allMappings(connection, db);
    const notices = seen
      .filter(isReadable)
      // 照合で取り込んだ通知が後から届くことも、送り直されることもある。同じ版は最初に控えたものだけを比べる。
      // 2 通目を後の時刻の姿とみなすと、その間に届いた店の変更を、客が元に戻したことになる
      .filter(
        ({ booking }, index, all) =>
          booking.revision !== all[index + 1]?.booking.revision,
      )
      .map(
        ({ booking, at, isListed }): Notice => ({
          wish: wishOf(booking, mapped),
          at,
          isListed,
        }),
      );
    return changesOf(notices, await this.historyOf(db, target.id), target, {
      sent: await this.sentOf(db, connection, target.external_id!),
      toldAt,
    });
  }

  /** この予約についてサイトから届いた姿の全部。新しい版から順。つなぎ直す前の接続で届いたものも入る */
  private seenOf(
    db: Tx,
    connection: channel_connections,
    externalId: string,
  ): Promise<Seen[]> {
    return db.$queryRaw<Seen[]>`
      SELECT e.id, e.status, e.payload AS booking, starts_with(e.event_id, ${LISTED}) AS "isListed",
        (extract(epoch FROM e.received_at) * 1000000)::float8 AS at
      FROM booking.inbound_events e JOIN booking.channel_connections c ON c.id = e.connection_id
      WHERE ${isSameSite(connection)} AND e.payload->>'externalId' = ${externalId}
      ORDER BY (e.payload->>'revision')::bigint DESC, e.received_at DESC, e.id`;
  }

  /** この予約についてサイトへ送った店の変更の全部。新しい版から順。つなぎ直す前の接続で送ったものも入る */
  private async sentOf(
    db: Tx,
    connection: channel_connections,
    externalId: string,
  ): Promise<Sent[]> {
    const rows = await db.$queryRaw<
      (Omit<Sent, 'at'> & { at: number | null })[]
    >`
      SELECT (extract(epoch FROM u.start_at) * 1000)::float8 AS "startMs", u.party_size AS "partySize",
        (extract(epoch FROM u.sent_at) * 1000000)::float8 AS "sentAt",
        (extract(epoch FROM u.delivered_at) * 1000000)::float8 AS at
      FROM booking.outbound_updates u JOIN booking.channel_connections c ON c.id = u.connection_id
      WHERE ${isSameSite(connection)} AND u.external_id = ${externalId}
      ORDER BY u.version DESC, u.id DESC`;
    return rows.map((row) => ({ ...row, at: row.at ?? Infinity }));
  }

  /**
   * 切れていた端末の操作は、届いた時刻（created_at）ではなく押した時刻（occurred_at）で、通知との後先を決める。
   * 届いた時刻で比べると、押した後・届く前のサイトの変更を «店が知っていて直した» と取り違え、知らせずに消す。
   * 端末の時計の大きなずれは、画面と LedgerWriter が直している。台帳の突き合わせ（merge.ts）も同じ時刻で決める
   */
  private historyOf(db: Tx, reservationId: string): Promise<Written[]> {
    return db.$queryRaw<Written[]>`
      SELECT kind, actor_kind = 'media' AS "isMedia", changes,
        (extract(epoch FROM LEAST(created_at, occurred_at)) * 1000000)::float8 AS at
      FROM booking.reservation_events WHERE reservation_id = ${reservationId}::uuid ORDER BY id`;
  }

  /**
   * 店の操作で、台帳に入れていなかった姿が入るようになったら、次の通知を待たずに入れ直す。
   * - 取り消しの間に届いた姿: 店が取り消しを戻したとき
   * - 店の修正のほうが新しかった姿: 店がその修正を «元に戻す» で取り消したとき。待つと、変更前の内容をサイトへ送る
   */
  private async planRestored(
    { storeId, command, before, after, patch }: LedgerWritten,
    tx: Tx,
  ): Promise<OutboxEntry[]> {
    const isUndo = command.type === 'batch.undo';
    const bookings = patch.flatMap((op) => {
      if (op.table !== 'reservations' || op.op !== 'update') return [];
      const now = after.reservations[op.id];
      if (!isOccupying(now.status) || !isFromMedia(now) || !now.externalId) {
        return [];
      }
      const isRestored = before.reservations[op.id]?.status === 'cancelled';
      if (!isRestored && !isUndo) return [];
      return [{ id: op.id, externalId: now.externalId, isRestored }];
    });
    if (bookings.length === 0) return [];
    const history = await this.links.history(storeId, tx);
    if (history.length === 0) return [];
    const entries: OutboxEntry[] = [];
    for (const site of new Set(bookings.map((row) => siteOf(history, row)))) {
      const own = bookings.filter((row) => siteOf(history, row) === site);
      const all = own.map(({ externalId }) => externalId);
      const restored = own.flatMap((row) =>
        row.isRestored ? [row.externalId] : [],
      );
      entries.push(
        ...(await this.reopen(tx, site, restored, isUndo ? all : [])),
      );
    }
    return entries;
  }

  /** 同じサイトから届いた通知のうち、上の 2 つに当たるものを、もう一度処理する */
  private async reopen(
    tx: Tx,
    site: channel_connections,
    restored: readonly string[],
    undone: readonly string[],
  ): Promise<OutboxEntry[]> {
    const rows = await tx.$queryRaw<{ id: string; connection_id: string }[]>`
      WITH seen AS (
        SELECT e.id, e.status, e.error, e.payload, e.payload->>'externalId' AS external_id,
          row_number() OVER (PARTITION BY e.payload->>'externalId'
            ORDER BY (e.payload->>'revision')::bigint DESC, e.received_at DESC, e.id) AS age
        FROM booking.inbound_events e JOIN booking.channel_connections c ON c.id = e.connection_id
        WHERE ${isSameSite(site)} AND e.payload->>'externalId' = ANY(${[...restored, ...undone]}))
      UPDATE booking.inbound_events e SET status = 'received', error = NULL, processed_at = NULL
      FROM seen s
      WHERE s.id = e.id AND s.payload ? 'guest' AND (
        (s.external_id = ANY(${restored}) AND s.error = ${HELD.reason})
        OR (s.external_id = ANY(${undone}) AND s.age = 1 AND s.status = 'processed' AND s.payload->>'status' = 'booked'))
      RETURNING e.id, e.connection_id`;
    return rows.map((row) => ({
      topic: INBOUND,
      connectionId: row.connection_id,
      payload: { id: row.id },
    }));
  }

  /** 初めて見る席の種類・コースを対応表へ。名前が同じなら結び付く */
  private async noteCodes(
    tx: Tx,
    { id: connectionId, store_id: storeId }: channel_connections,
    { seatTypeCode, courses }: ChannelBooking,
  ): Promise<void> {
    if (!seatTypeCode && courses.length === 0) return;
    const known = await this.links.mappings(connectionId, tx);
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
    await this.links.saveCatalog({ connectionId, storeId }, catalog, tx);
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

  /**
   * 台帳に入れられなかった 1 通を、店の人に見せる。だれの予約かはサイトの予約番号で探してもらう。
   * 番号を返したら、確定した後に announce を呼ぶ
   */
  private async report(
    tx: Tx,
    { id, store_id: storeId }: channel_connections,
    booking: ChannelBooking | null,
    code: 'channel_rejected' | 'channel_unreadable',
    reason: string | null = null,
  ): Promise<number | null> {
    // 店の行を先に取る。同時に 2 通が入れられなくても、知らせは 1 件
    await this.ledger.lockStore(tx, storeId);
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
  }
}

const PROCESSED: ChannelReceipt = { result: 'processed', reason: null };
const OLDER: ChannelReceipt = { result: 'ignored', reason: 'older_revision' };
const DUPLICATE: ChannelReceipt = { result: 'ignored', reason: 'duplicate' };
/** 店が取り消した予約に届いた。店が取り消しを戻したら入れ直す（planRestored） */
const HELD: ChannelReceipt = { result: 'ignored', reason: 'already_cancelled' };
const REFUSED: ChannelReceipt = {
  result: 'failed',
  reason: 'rejected_by_ledger',
};
/** 古い通知をきっかけに書いたときは、古い通知のほうの結果を残す */
const receiptOf = ({ isOld }: Operation, receipt: ChannelReceipt) =>
  isOld ? OLDER : receipt;
/** 台帳に入れたか、入れられずに受信箱で知らせたもの */
const TOLD: ReadonlySet<ChannelEventResult> = new Set(['processed', 'failed']);
const bookingOf = ({ payload }: inbound_events) =>
  payload as unknown as ChannelBooking;
/** 予約の内容が残っている（取り消しの通知と、お客様の情報を消した控えは比べない） */
const isReadable = ({ booking }: Seen) =>
  booking.status === 'booked' && 'guest' in booking;

/** ⚠️ 店の行（lockStore）より後に取る。これを持ったまま店の行を待つと、台帳の書き込みと互いに待ち続ける */
const lockBooking = (
  tx: Tx,
  { store_id: storeId }: channel_connections,
  { externalId }: ChannelBooking,
) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`channel:${storeId}:${externalId}`}, 0))`;
