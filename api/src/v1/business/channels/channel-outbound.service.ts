import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { ChannelInventory } from '@shared/contracts/channels';
import { withoutExpiredHolds } from '@shared/domain/ledger/clock';
import { isFromMedia } from '@shared/domain/ledger/select';
import { addDays, toServiceTime } from '@shared/domain/serviceDate';
import {
  type channel_connections,
  Prisma,
} from '../../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../../core/business';
import {
  enqueueOutbox,
  LedgerRepository,
  type LedgerWritten,
  OutboxDispatcher,
  type OutboxEntry,
  type OutboxMessage,
  OutboxPermanentError,
  OutboxRegistry,
} from '../../../core/ledger';
import { isOver } from './channel-changes';
import { ChannelInboundService } from './channel-inbound.service';
import {
  ChannelLinks,
  isSameSite,
  linkOf,
  siteOf,
} from './channel-links.service';
import { ChannelNotices } from './channel-notices.service';
import { closedInventory, inventoryOf } from './inventory';
import {
  SiteNotReached,
  type SiteStatusUpdate,
} from './site-controller.adapter';

const INVENTORY = 'channel.inventory';
const STATUS = 'channel.status';
/** 店の名前・営業時間・休業日を直したとき（stores の StorePublisher が積む） */
const STORE_INFO = 'channel.store_info';
const ALL_DAYS = 'all';
/** まとめて読む日数。長すぎると 1 回の読み込みが店のほかの操作を待たせる */
const CHUNK = 14;
/** 店の人の取り消しは «元に戻す» ことがある。サイトは伝えるとすぐ客にメールを出す */
const STAFF_DELAY_MS = 60_000;
/** 通信できない状態がこれだけ続いたら、受信箱に出す。数分の瞬断では出さない */
export const DOWN_NOTICE_MS = 10 * 60_000;
/** 通信できない間は、この間隔で «戻ったか» を確かめる。送り直しの間隔は倍々に延びるので、それだけに頼らない */
const PROBE_MS = 5 * 60_000;
/** 接続し直したときに、送れていない変更を引き継ぐ期間。来店からこれだけ過ぎた予約は引き継がない */
const CARRY_OVER = Prisma.sql`interval '1 day'`;
/** 席の数え方が変わる変更。受信箱・メモだけの変更では送らない */
const STOCK_TABLES = new Set([
  'reservations',
  'reservation_tables',
  'table_blocks',
  'service_days',
]);

/** #2194 台帳の動きを、サイトの在庫と予約の状態に反映する */
@Injectable()
export class ChannelOutboundService implements OnModuleInit {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly links: ChannelLinks,
    private readonly inbound: ChannelInboundService,
    private readonly ledger: LedgerRepository,
    private readonly outbox: OutboxRegistry,
    private readonly dispatcher: OutboxDispatcher,
    private readonly notices: ChannelNotices,
  ) {}

  onModuleInit(): void {
    this.outbox.plan((written, tx) => this.plan(written, tx));
    this.outbox.handle(INVENTORY, (message) =>
      this.track(message, (row) =>
        this.pushInventory(row, String(message.payload.date)),
      ),
    );
    this.outbox.handle(STATUS, async (message) => {
      const reservationId = String(message.payload.reservationId);
      // サイトとの通信ではないので、失敗しても «つながっていません» にしない。待ち行列が後でやり直す
      await this.catchUp(message, reservationId);
      await this.track(message, (row) => this.pushStatus(row, reservationId));
    });
    // 営業時間と休業日は台帳の操作ではない。直した時点で売れる席を数え直して送る
    this.outbox.handle(STORE_INFO, (message) =>
      this.track(message, (row) => this.pushInventory(row, ALL_DAYS)),
    );
  }

  /** 売る日の全部を送り直す（つないだとき・止めたとき・席や営業時間を直したとき・毎日） */
  async requestAll(tx: Tx, row: channel_connections): Promise<void> {
    await enqueueOutbox(tx, row.store_id, [inventoryFor(row.id, ALL_DAYS)]);
  }

  /**
   * 定期の見回り。日が変わった店と、席・営業時間・受け方を直した店を送り直す。
   * その変更は台帳の操作ではないので、番号（change_log）で気づく。通信できない店には、戻ったかを確かめに行く
   */
  async sweep(): Promise<{ queued: number }> {
    await this.watchDown();
    await this.forgetUnsent();
    const rows = await this.transaction.db.$queryRaw<
      { id: string; store_id: string }[]
    >`
      SELECT c.id, c.store_id FROM booking.channel_connections c
        JOIN business.stores s ON s.id = c.store_id
      WHERE c.kind = 'site_controller' AND c.status IN ('active', 'error')
        AND (c.config->'synced'->>'date' IS DISTINCT FROM (now() AT TIME ZONE s.timezone)::date::text
          OR EXISTS (SELECT 1 FROM booking.change_log l WHERE l.store_id = c.store_id
            AND l.seq > (c.config->'synced'->>'seq')::bigint AND l.entity IN ('table', 'course')))
        AND NOT EXISTS (SELECT 1 FROM booking.outbox o WHERE o.store_id = c.store_id
          AND o.topic = ${INVENTORY} AND o.coalesce_key = ${ALL_DAYS} AND o.status IN ('pending', 'sending'))
      UNION
      SELECT c.id, c.store_id FROM booking.channel_connections c
      WHERE c.kind = 'site_controller' AND c.status = 'error'
        AND c.last_error_at < now() - ${PROBE_MS / 1000} * interval '1 second'`;
    for (const row of rows) {
      await this.transaction.run((tx) =>
        enqueueOutbox(tx, row.store_id, [inventoryFor(row.id, ALL_DAYS)]),
      );
    }
    if (rows.length > 0) this.dispatcher.kick();
    return { queued: rows.length };
  }

  /** 店の変更を、もう一度サイトへ送る（照合で «反映されていない» と分かったもの） */
  async resendStatuses(
    row: channel_connections,
    reservationIds: readonly string[],
  ): Promise<void> {
    if (reservationIds.length === 0) return;
    await this.transaction.run((tx) =>
      enqueueOutbox(
        tx,
        row.store_id,
        reservationIds.map((id) => statusFor(row.id, id)),
      ),
    );
    this.dispatcher.kick();
  }

  /**
   * #2393 接続をやり直す前に、同じサイトへ送れていない店の変更。来店から 1 日を過ぎた予約は含めない
   * （接続をやり直すまでに日が空くことがある。終わった予約の連絡が、お客様に届く）
   */
  unsentBefore(
    row: channel_connections,
    db: Tx = this.transaction.db,
  ): Promise<Unsent[]> {
    return db.$queryRaw<Unsent[]>`
      SELECT o.id, r.id AS "reservationId", r.external_id AS "externalId",
        CASE WHEN o.status = 'pending' THEN o.next_attempt_at END AS "notBefore"
      FROM booking.outbox o JOIN booking.channel_connections c ON c.id = o.connection_id
        JOIN booking.reservations r ON r.store_id = o.store_id AND r.id::text = o.coalesce_key
      WHERE ${isSameSite(row)} AND c.id <> ${row.id}::uuid
        AND o.topic = ${STATUS} AND o.status IN ('pending', 'failed')
        AND r.start_at > now() - ${CARRY_OVER}
        -- 送れなかった後に、同じ予約の新しい変更が届いている
        AND NOT EXISTS (SELECT 1 FROM booking.outbox n WHERE n.connection_id = o.connection_id AND n.topic = o.topic
          AND n.coalesce_key = o.coalesce_key AND n.status = 'sent' AND n.id > o.id)
      ORDER BY o.id
      FOR UPDATE OF o`;
  }

  /**
   * #2393 上の変更を、いまの接続に引き継ぐ。引き継いだ予約のサイトの番号を返す。
   * 接続していない間にサイトで変わった内容を台帳に入れてから呼ぶ（変更前の日時・人数で、サイトを上書きしない）
   */
  async carryOver(row: channel_connections): Promise<ReadonlySet<string>> {
    const unsent = await this.transaction.run(async (tx) => {
      const found = await this.unsentBefore(row, tx);
      await tx.outbox.updateMany({
        where: { id: { in: found.map(({ id }) => id) }, status: 'failed' },
        data: { status: 'superseded' },
      });
      // 店の人が «元に戻す» ことのできる間は、接続をやり直しても送らない
      const waiting = new Map(
        found.map(({ reservationId, notBefore }) => [reservationId, notBefore]),
      );
      await enqueueOutbox(
        tx,
        row.store_id,
        [...waiting].map(([id, notBefore]) => ({
          ...statusFor(row.id, id),
          notBefore: notBefore ?? undefined,
        })),
      );
      return found;
    });
    if (unsent.length > 0) this.dispatcher.kick();
    return new Set(unsent.map(({ externalId }) => externalId));
  }

  /**
   * #2405 接続を解除したままの店で、引き継ぐ期間を過ぎた «送れなかった記録» を消す。解除している間も、予約を変更する
   * たびに控える（carryOver）。引き継がない記録を残すと、接続し直さない店で増え続ける
   */
  private async forgetUnsent(): Promise<void> {
    await this.transaction.db.$executeRaw`
      DELETE FROM booking.outbox o USING booking.channel_connections c
      WHERE c.id = o.connection_id AND c.kind = 'site_controller' AND c.status = 'disconnected'
        AND o.topic = ${STATUS} AND o.status = 'failed'
        AND NOT EXISTS (SELECT 1 FROM booking.reservations r WHERE r.store_id = o.store_id
          AND r.id::text = o.coalesce_key AND r.start_at > now() - ${CARRY_OVER})`;
  }

  /** 通信できない状態が続いている店を、受信箱に出す。1 回の停止に 1 件 */
  private async watchDown(): Promise<void> {
    const rows = await this.transaction.db.$queryRaw<
      { id: string; store_id: string; since_ms: number }[]
    >`
      SELECT id, store_id, (config->>'downSinceMs')::float8 AS since_ms FROM booking.channel_connections
      WHERE kind = 'site_controller' AND status = 'error'
        AND (config->>'downSinceMs')::float8 < ${Date.now() - DOWN_NOTICE_MS}`;
    for (const row of rows) {
      await this.notices.raise(row, 'channel_down', row.since_ms, {
        sinceMs: row.since_ms,
      });
    }
  }

  private async plan(written: LedgerWritten, tx: Tx): Promise<OutboxEntry[]> {
    const { storeId, before, after, patch, actor } = written;
    const isReception = patch.some((op) => op.table === 'store_settings');
    const isStock = patch.some((op) => STOCK_TABLES.has(op.table));
    if (!isReception && !isStock) return [];
    // 接続を解除している間の変更も控える。同じサイトに接続し直したときに送る（carryOver）
    const history = await this.links.history(storeId, tx);
    if (history.length === 0) return [];
    const [row] = history;
    const ids = new Set(
      patch.flatMap((op) =>
        op.table === 'reservations'
          ? [op.op === 'insert' ? op.row.id : op.id]
          : [],
      ),
    );
    const entries: OutboxEntry[] = [];
    if (row.status !== 'paused' && row.status !== 'disconnected') {
      // 日をまたいで動かした予約は、元の日の席も空く
      const dates = new Set([after.serviceDate]);
      for (const id of ids) {
        for (const state of [before, after]) {
          const date = state.reservations[id]?.serviceDate;
          if (date) dates.add(date);
        }
      }
      const targets = isReception ? [ALL_DAYS] : [...dates];
      entries.push(...targets.map((date) => inventoryFor(row.id, date)));
    }
    if (actor.kind === 'media') return entries;
    for (const id of ids) {
      const [was, now] = [before.reservations[id], after.reservations[id]];
      if (!was || !now?.externalId || !isFromMedia(now)) continue;
      const isSame =
        was.status === now.status &&
        was.startMs === now.startMs &&
        was.partySize === now.partySize;
      if (isSame) continue;
      const site = siteOf(history, { id, externalId: now.externalId });
      entries.push({
        ...statusFor(site.id, id),
        notBefore: new Date(Date.now() + STAFF_DELAY_MS),
      });
    }
    return entries;
  }

  /** 送れたことを接続に残す。送れなかったことは `reach` が残す */
  private async track(
    { connectionId }: OutboxMessage,
    push: (row: channel_connections) => Promise<void>,
  ): Promise<void> {
    const { db } = this.transaction;
    const row = await db.channel_connections.findUnique({
      where: { id: connectionId ?? '' },
    });
    if (!row) return;
    await push(row);
    await this.links.noteSuccess(row);
    if (row.status === 'error') await this.recover(row);
  }

  /**
   * サイトとの通信 1 回。失敗を接続に残す。画面の «つながっていません» はこれを見る。
   * DB の失敗（数え直し・送信の記録）は通信の失敗ではないので、ここに含めない。待ち行列が後でやり直す
   */
  private async reach(
    { id }: channel_connections,
    send: () => Promise<void>,
  ): Promise<void> {
    try {
      await send();
    } catch (error) {
      await this.links.noteFailure(id, 'unreachable');
      throw error;
    }
  }

  /** つながり直した。途中であきらめたものも送り直す */
  async recover(row: channel_connections): Promise<void> {
    await this.transaction.run(async (tx) => {
      const count = await tx.$executeRaw`
        UPDATE booking.channel_connections SET status = 'active', last_error = NULL, updated_at = now(),
          config = config - 'downSinceMs'
        WHERE id = ${row.id}::uuid AND status = 'error'`;
      if (count === 0) return;
      await tx.$executeRaw`
        UPDATE booking.outbox SET next_attempt_at = now()
        WHERE connection_id = ${row.id}::uuid AND status = 'pending' AND attempts > 0`;
      const failed = await tx.outbox.findMany({
        where: { connection_id: row.id, status: 'failed' },
        select: { id: true, topic: true, payload: true },
      });
      if (failed.length === 0) return;
      await tx.outbox.updateMany({
        where: { id: { in: failed.map(({ id }) => id) } },
        data: { status: 'superseded' },
      });
      const reservationIds = new Set(
        failed
          .filter(({ topic }) => topic === STATUS)
          .map(({ payload }) =>
            String((payload as { reservationId: string }).reservationId),
          ),
      );
      await enqueueOutbox(tx, row.store_id, [
        inventoryFor(row.id, ALL_DAYS),
        ...[...reservationIds].map((id) => statusFor(row.id, id)),
      ]);
    });
    await this.notices.clear(row, 'channel_down');
    this.dispatcher.kick();
  }

  private async pushInventory(
    row: channel_connections,
    date: string,
  ): Promise<void> {
    const isOpen = row.status === 'active' || row.status === 'error';
    const isAll = date === ALL_DAYS;
    // 止めたときに «満席» を送ってある。1 日ぶんの更新で開け直さない
    if (!isOpen && !isAll) return;
    const { db } = this.transaction;
    const { timeZone, settings } = await this.ledger.readHead(db, row.store_id);
    const seq = await this.ledger.readSeq(db, row.store_id);
    const { serviceDate: today } = toServiceTime(
      new Date(),
      timeZone,
      settings.dayEndHour,
    );
    const last = addDays(today, settings.webMaxDaysAhead);
    if (!isAll && (date < today || date > last)) return;
    const [from, to] = isAll ? [today, last] : [date, date];
    const adapter = this.links.adapterOf(row);
    const externalIds = await this.externalIdsOf(row.id);
    for (let start = from; start <= to; start = addDays(start, CHUNK)) {
      const dates: string[] = [];
      for (let day = start; day <= to && dates.length < CHUNK; ) {
        dates.push(day);
        day = addDays(day, 1);
      }
      const days = isOpen
        ? await this.count(row.store_id, dates, seq, externalIds)
        : dates.map((day) => closedInventory(day, seq));
      await this.reach(row, () => adapter.pushInventory(linkOf(row), days));
    }
    if (!isAll) return;
    const calendarDate = toServiceTime(new Date(), timeZone, 24).serviceDate;
    await db.$executeRaw`
      UPDATE booking.channel_connections SET config = config || ${JSON.stringify({ synced: { date: calendarDate, seq } })}::jsonb
      WHERE id = ${row.id}::uuid`;
  }

  private async count(
    storeId: string,
    dates: readonly string[],
    seq: number,
    externalIds: ReadonlyMap<string, string>,
  ): Promise<ChannelInventory[]> {
    const { db } = this.transaction;
    const nowMs = Date.now();
    const states = await this.ledger.loadDays(db, storeId, dates, seq);
    const days: ChannelInventory[] = [];
    for (const state of states) {
      days.push(
        inventoryOf(withoutExpiredHolds(state, nowMs), {
          nowMs,
          externalIds,
          isStoreOffline: await this.ledger.isStoreOffline(db, state, nowMs),
        }),
      );
    }
    return days;
  }

  private async externalIdsOf(id: string): Promise<Map<string, string>> {
    const mapped = await this.links.mappings(id);
    return new Map(
      [...mapped.values()].flatMap((row) =>
        row.kind === 'seat_type' && row.internal_id
          ? [[row.internal_id, row.external_id]]
          : [],
      ),
    );
  }

  /** サイトの変更が台帳に入る前に送ると、変更前の日時・人数でサイトを上書きする。先に台帳へ入れる */
  private async catchUp(
    { connectionId }: OutboxMessage,
    reservationId: string,
  ): Promise<void> {
    const target = await this.transaction.db.reservations.findUnique({
      where: { id: reservationId },
      select: { external_id: true, status: true },
    });
    // 取り消しは、日時・人数によらず伝える
    if (!connectionId || !target?.external_id || isOver(target.status)) return;
    await this.inbound.catchUp(connectionId, target.external_id);
  }

  private async pushStatus(
    row: channel_connections,
    reservationId: string,
  ): Promise<void> {
    const target = await this.transaction.db.reservations.findUnique({
      where: { id: reservationId },
    });
    if (!target?.external_id) return;
    // «送った» にすると、接続をやり直しても伝わらない。送れなかったものとして残す（carryOver）
    if (row.status === 'disconnected') {
      throw new OutboxPermanentError('CHANNEL_DISCONNECTED');
    }
    // 待っている間にサイトの側で取り消された。伝えるものが無い
    if (target.cancelled_by === 'media') return;
    const update: SiteStatusUpdate = {
      externalId: target.external_id,
      version: target.lock_no,
      status: target.status as SiteStatusUpdate['status'],
      startMs: target.start_at.getTime(),
      partySize: target.party_size,
    };
    const adapter = this.links.adapterOf(row);
    await this.recordSent(row.id, update, () =>
      this.reach(row, () => adapter.pushStatus(linkOf(row), update)),
    );
  }

  /**
   * サイトへ送った内容と、届いた時刻を残す。次の通知や照合の一覧に載って戻ったとき、客の変更・取り消しと取り違えない
   * （channel-changes、channel-reconcile）。
   * 送る前に控える。届いた後・記録する前に止まっても、«届いたかもしれない» と分かる
   */
  private async recordSent(
    connectionId: string,
    { externalId, version, status, startMs, partySize }: SiteStatusUpdate,
    push: () => Promise<void>,
  ): Promise<void> {
    const { db } = this.transaction;
    const [{ id }] = await db.$queryRaw<{ id: bigint }[]>`
      INSERT INTO booking.outbound_updates (connection_id, external_id, version, status, start_at, party_size)
      VALUES (${connectionId}::uuid, ${externalId}, ${version}, ${status}, ${new Date(startMs)}, ${partySize})
      RETURNING id`;
    try {
      await push();
    } catch (error) {
      if (error instanceof SiteNotReached) {
        await db.$executeRaw`DELETE FROM booking.outbound_updates WHERE id = ${id}`;
      }
      throw error;
    }
    await db.$executeRaw`
      UPDATE booking.outbound_updates SET delivered_at = clock_timestamp() WHERE id = ${id}`;
  }
}

type Unsent = {
  id: bigint;
  reservationId: string;
  externalId: string;
  /** まだ送る時刻が来ていないもの。送れなかったものは null */
  notBefore: Date | null;
};

const inventoryFor = (connectionId: string, date: string): OutboxEntry => ({
  topic: INVENTORY,
  connectionId,
  payload: { date },
  coalesceKey: date,
});
const statusFor = (
  connectionId: string,
  reservationId: string,
): OutboxEntry => ({
  topic: STATUS,
  connectionId,
  payload: { reservationId },
  coalesceKey: reservationId,
});
