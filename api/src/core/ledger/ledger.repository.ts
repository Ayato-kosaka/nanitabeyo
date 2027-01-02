import { Injectable } from '@nestjs/common';
import type { CalendarOverride } from '@shared/domain/availability';
import { japaneseHolidayName } from '@shared/domain/holidays';
import {
  buildLedgerState,
  type ChangeLogEntry,
  dayRange,
  type LedgerStateInput,
} from '@shared/domain/ledger/patch';
import { readMerged } from '@shared/domain/ledger/merged';
import type {
  CourseLine,
  FieldChange,
  LedgerActor,
  LedgerEvent,
  LedgerRows,
  LedgerRowTable,
  LedgerSettings,
  LedgerState,
  PatchOp,
  ServiceDay,
} from '@shared/domain/ledger/types';
import {
  Prisma,
  type reservation_events,
} from '../../../../shared/prisma/client';
import type { Tx } from '../business/business-transaction';
import { type DeviceWatch, isGuarded, isWatchedTime } from './store-offline';
import {
  type Cell,
  COLUMNS,
  ROW_COLUMNS,
  selectList,
  toCells,
} from './ledger-columns';

type Json = Prisma.Sql;
/** 行を JSON の配列にして 1 列で返す。往復を 1 回にするため、台帳の全部の表を 1 本の SQL で読む */
const rowsOf = (query: Json) =>
  Prisma.sql`COALESCE((SELECT json_agg(row_to_json(x)) FROM (${query}) x), '[]'::json)`;
const table = (name: string) => Prisma.raw(`booking.${name}`);
const list = (cells: Json[]) => Prisma.join(cells, ', ');

export type StoreHead = { timeZone: string; settings: LedgerSettings };
const isHoliday = ({ timeZone }: StoreHead, serviceDate: string) =>
  timeZone === 'Asia/Tokyo' && japaneseHolidayName(serviceDate) !== null;
/** 台帳の判定が出す変更と、台帳の外で直した物（卓・コース・申し送り） */
export type LoggedChange = Omit<ChangeLogEntry, 'entity'> & {
  entity: ChangeLogEntry['entity'] | 'table' | 'course' | 'note';
};
export type ChangeRow = {
  seq: number;
  entity: string;
  entityId: string;
  op: 'upsert' | 'delete';
};

/** #2194 台帳の読み書き。判定は持たない（shared/domain/ledger が正） */
@Injectable()
export class LedgerRepository {
  /**
   * 店の行をロックして、いまの番号を返す。台帳に書く処理は、必ず最初にこれを呼ぶ。
   * 同じ店の書き込みが 1 列に並ぶので、番号に抜けができず、判定と書き込みの間に割り込まれない。
   */
  async lockStore(tx: Tx, storeId: string): Promise<number> {
    const [row] = await tx.$queryRaw<{ last_seq: bigint }[]>`
      INSERT INTO booking.store_sync AS s (store_id) VALUES (${storeId}::uuid)
      ON CONFLICT (store_id) DO UPDATE SET last_seq = s.last_seq
      RETURNING s.last_seq`;
    return Number(row.last_seq);
  }

  async readSeq(tx: Tx, storeId: string): Promise<number> {
    const row = await tx.store_sync.findUnique({
      where: { store_id: storeId },
    });
    return Number(row?.last_seq ?? 0);
  }

  async readHead(tx: Tx, storeId: string): Promise<StoreHead> {
    const [row] = await tx.$queryRaw<
      {
        timezone: string;
        settings: LedgerSettings;
      }[]
    >`
      SELECT s.timezone, (SELECT row_to_json(x) FROM (
        SELECT ${selectList(COLUMNS.settings, 't')} FROM booking.store_settings t WHERE t.store_id = s.id
      ) x) AS settings
      FROM business.stores s WHERE s.id = ${storeId}::uuid`;
    if (!row?.settings) throw new Error('LEDGER_STORE_SETTINGS_MISSING');
    return {
      timeZone: row.timezone,
      settings: row.settings,
    };
  }

  /**
   * 1 日ぶんの台帳。前後の日の «時間が重なる予約» も入る（深夜営業で、前の日の客がまだ卓にいる）。
   * @param reservationIds ほかの日の予約でも必ず入れるもの（日にちを変える操作の相手）
   * @param inboxIds 台帳に書く処理だけが渡す。受信箱は新しい順に上限まで読むので、ここに挙げたものと、
   *   読み込んだ予約の未対応のものを、上限とは別に入れる（#2393 入れないと、古い案内が解消しても閉じられない）
   */
  async loadState(
    tx: Tx,
    storeId: string,
    serviceDate: string,
    seq: number,
    reservationIds: readonly string[] = [],
    inboxIds?: readonly string[],
  ): Promise<LedgerState> {
    const [state] = await this.loadDays(
      tx,
      storeId,
      [serviceDate],
      seq,
      reservationIds,
      inboxIds,
    );
    return state;
  }

  /**
   * 続いた何日かぶんの台帳を、SQL 1 本で読む（客の予約の暦）。
   * 2 日以上のときは、席の判定に使わない受信箱を読まない。
   * @param dates 早い順で、抜けの無い日付
   */
  async loadDays(
    tx: Tx,
    storeId: string,
    dates: readonly string[],
    seq: number,
    reservationIds: readonly string[] = [],
    inboxIds?: readonly string[],
  ): Promise<LedgerState[]> {
    const head = await this.readHead(tx, storeId);
    const [firstDate, lastDate] = [dates[0], dates[dates.length - 1]];
    const range = {
      startMs: dayRange({ serviceDate: firstDate, ...head }).startMs,
      endMs: dayRange({ serviceDate: lastDate, ...head }).endMs,
    };
    const store = Prisma.sql`${storeId}::uuid`;
    const from = Prisma.sql`${firstDate}::text::date`;
    const to = Prisma.sql`${lastDate}::text::date`;
    const start = Prisma.sql`to_timestamp(${range.startMs}::double precision / 1000)`;
    const end = Prisma.sql`to_timestamp(${range.endMs}::double precision / 1000)`;
    const days = Prisma.sql`r.store_id = ${store} AND (
      (r.service_date BETWEEN ${from} - 1 AND ${to} + 1
        AND (r.service_date BETWEEN ${from} AND ${to} OR (r.start_at < ${end} AND r.end_at > ${start})))
      OR r.id = ANY(${[...reservationIds]}::uuid[]))`;
    const inboxLimit = dates.length === 1 ? 500 : 0;
    const alwaysInbox = inboxIds
      ? Prisma.sql`i.id = ANY(${[...inboxIds]}::uuid[]) OR (i.status = 'open'
          AND i.reservation_id IN (SELECT r.id FROM booking.reservations r WHERE ${days}))`
      : Prisma.sql`false`;
    type Rows = Omit<
      LedgerStateInput,
      | 'storeId'
      | 'serviceDate'
      | 'timeZone'
      | 'isHoliday'
      | 'seq'
      | 'settings'
      | 'day'
      | 'overrides'
    > & {
      days: ServiceDay[];
      overrides: (CalendarOverride & { serviceDate: string })[];
    };
    const [rows] = await tx.$queryRaw<Rows[]>`
      SELECT
        ${rowsOf(Prisma.sql`SELECT ${selectList(ROW_COLUMNS.reservations, 'r')} FROM booking.reservations r
          WHERE ${days} ORDER BY r.start_at, r.id`)} AS reservations,
        ${rowsOf(Prisma.sql`SELECT t.reservation_id AS "reservationId", ${selectList(COLUMNS.seats, 't')}
          FROM booking.reservations r JOIN booking.reservation_tables t ON t.reservation_id = r.id
          WHERE ${days} ORDER BY t.created_at, t.id`)} AS seats,
        ${rowsOf(Prisma.sql`SELECT c.reservation_id AS "reservationId", ${selectList(COLUMNS.courseLines, 'c')}
          FROM booking.reservations r JOIN booking.reservation_courses c ON c.reservation_id = r.id
          WHERE ${days} ORDER BY c.id`)} AS "courseLines",
        ${rowsOf(Prisma.sql`SELECT ${selectList(COLUMNS.tables, 't')} FROM booking.tables t
          WHERE t.store_id = ${store} ORDER BY t.sort_order, t.id`)} AS tables,
        ${rowsOf(Prisma.sql`SELECT ${selectList(COLUMNS.areas, 'a')} FROM booking.areas a
          WHERE a.store_id = ${store} ORDER BY a.sort_order, a.id`)} AS areas,
        ${rowsOf(Prisma.sql`SELECT ${selectList(COLUMNS.seatTypes, 'k')} FROM booking.seat_types k
          WHERE k.store_id = ${store} ORDER BY k.sort_order, k.id`)} AS "seatTypes",
        ${rowsOf(Prisma.sql`SELECT ${selectList(COLUMNS.groups, 'g')},
            ARRAY(SELECT m.table_id FROM booking.table_group_members m WHERE m.group_id = g.id ORDER BY m.table_id) AS "tableIds"
          FROM booking.table_groups g WHERE g.store_id = ${store} AND g.is_active ORDER BY g.priority, g.id`)} AS groups,
        ${rowsOf(Prisma.sql`SELECT ${selectList(COLUMNS.courses, 'c')} FROM booking.courses c
          WHERE c.store_id = ${store} ORDER BY c.sort_order, c.id`)} AS courses,
        ${rowsOf(Prisma.sql`SELECT ${selectList(ROW_COLUMNS.table_blocks, 'b')} FROM booking.table_blocks b
          WHERE b.store_id = ${store} AND b.start_at < ${end} AND b.end_at > ${start} ORDER BY b.start_at, b.id`)} AS blocks,
        ${rowsOf(Prisma.sql`SELECT ${selectList(ROW_COLUMNS.waitlist, 'w')} FROM booking.waitlist w
          WHERE w.store_id = ${store} AND w.service_date BETWEEN ${from} AND ${to} ORDER BY w.created_at, w.id`)} AS waitlist,
        ${rowsOf(Prisma.sql`SELECT ${selectList(ROW_COLUMNS.staff_sections, 's')} FROM booking.staff_sections s
          WHERE s.store_id = ${store} AND s.service_date BETWEEN ${from} AND ${to} ORDER BY s.id`)} AS sections,
        ${rowsOf(Prisma.sql`SELECT ${selectList(ROW_COLUMNS.inbox_items, 'i')} FROM booking.inbox_items i
          WHERE i.store_id = ${store} AND (${alwaysInbox} OR i.id IN (
            SELECT n.id FROM booking.inbox_items n
            WHERE n.store_id = ${store} AND (n.status = 'open' OR n.handled_at > now() - interval '1 day')
            ORDER BY n.created_at DESC, n.id LIMIT ${inboxLimit}))
          ORDER BY i.created_at DESC, i.id`)} AS inbox,
        ${rowsOf(Prisma.sql`SELECT ${selectList(ROW_COLUMNS.service_days, 'd')} FROM booking.service_days d
          WHERE d.store_id = ${store} AND d.service_date BETWEEN ${from} AND ${to}`)} AS days,
        ${rowsOf(Prisma.sql`SELECT ${selectList(COLUMNS.periods, 'p')} FROM booking.service_periods p WHERE p.store_id = ${store} AND p.is_active ORDER BY p.sort_order, p.start_minute`)} AS periods,
        ${rowsOf(Prisma.sql`SELECT o.service_date AS "serviceDate", ${selectList(COLUMNS.overrides, 'o')} FROM booking.calendar_overrides o
          WHERE o.store_id = ${store} AND o.service_date BETWEEN ${from} AND ${to} ORDER BY o.start_minute`)} AS overrides,
        ${rowsOf(Prisma.sql`SELECT ${selectList(COLUMNS.durationRules, 'u')} FROM booking.duration_rules u WHERE u.store_id = ${store} ORDER BY u.min_party, u.id`)} AS "durationRules"`;
    const always = new Set(reservationIds);
    return dates.map((serviceDate) => {
      const day = dayRange({ serviceDate, ...head });
      const isInDay = (row: { startMs: number; endMs: number }) =>
        row.startMs < day.endMs && row.endMs > day.startMs;
      const isOfDay = (row: { serviceDate: string }) =>
        row.serviceDate === serviceDate;
      const reservations = rows.reservations.filter(
        (row) => isOfDay(row) || isInDay(row) || always.has(row.id),
      );
      const ids = new Set(reservations.map((row) => row.id));
      const { days: dayRows, ...shared } = rows;
      return buildLedgerState({
        ...shared,
        reservations,
        seats: rows.seats.filter((row) => ids.has(row.reservationId)),
        courseLines: rows.courseLines.filter((row) =>
          ids.has(row.reservationId),
        ),
        blocks: rows.blocks.filter(isInDay),
        waitlist: rows.waitlist.filter(isOfDay),
        sections: rows.sections.filter(isOfDay),
        overrides: rows.overrides
          .filter(isOfDay)
          .map(({ serviceDate: _date, ...override }) => override),
        day: dayRows.find(isOfDay) ?? null,
        storeId,
        serviceDate,
        seq,
        ...head,
        isHoliday: isHoliday(head, serviceDate),
      });
    });
  }

  /** その日の営業時間だけ。予約を読まずに «開いている時間か» を見る */
  async readHours(
    tx: Tx,
    storeId: string,
    serviceDate: string,
  ): Promise<Parameters<typeof isWatchedTime>[0]> {
    const head = await this.readHead(tx, storeId);
    const store = Prisma.sql`${storeId}::uuid`;
    const [rows] = await tx.$queryRaw<
      Pick<LedgerState, 'periods' | 'overrides'>[]
    >`
      SELECT
        ${rowsOf(Prisma.sql`SELECT ${selectList(COLUMNS.periods, 'p')} FROM booking.service_periods p WHERE p.store_id = ${store} AND p.is_active`)} AS periods,
        ${rowsOf(Prisma.sql`SELECT ${selectList(COLUMNS.overrides, 'o')} FROM booking.calendar_overrides o
          WHERE o.store_id = ${store} AND o.service_date = ${serviceDate}::text::date`)} AS overrides`;
    return {
      ...head,
      ...rows,
      serviceDate,
      isHoliday: isHoliday(head, serviceDate),
    };
  }

  /** 店の端末の通信の様子。判定は store-offline.ts */
  async readDeviceWatch(
    tx: Tx,
    storeId: string,
    nowMs: number,
  ): Promise<DeviceWatch> {
    const [row] = await tx.$queryRaw<
      {
        last_seen_at: Date | null;
        has_pending: boolean;
        notice: { id: string; backMs: number | null } | null;
      }[]
    >`
      SELECT max(v.last_seen_at) AS last_seen_at,
        COALESCE(bool_or(v.pending_count > 0 AND v.last_seen_at > ${new Date(nowMs)}::timestamptz - interval '5 minutes'), false) AS has_pending,
        (SELECT json_build_object('id', i.id, 'backMs', i.payload -> 'backMs') FROM booking.inbox_items i
          WHERE i.store_id = ${storeId}::uuid AND i.status = 'open' AND i.kind = 'web_guard'
          ORDER BY i.created_at DESC LIMIT 1) AS notice
      FROM business.devices v WHERE v.store_id = ${storeId}::uuid AND v.revoked_at IS NULL`;
    return {
      lastSeenMs: row.last_seen_at?.getTime() ?? null,
      hasPending: row.has_pending,
      notice: row.notice,
    };
  }

  /** 店の端末がすべて切れていて、ネットの受付を控えるか */
  async isStoreOffline(
    tx: Tx,
    state: LedgerState,
    nowMs: number,
  ): Promise<boolean> {
    if (!isWatchedTime(state, nowMs)) return false;
    return isGuarded(
      await this.readDeviceWatch(tx, state.storeId, nowMs),
      nowMs,
    );
  }

  /**
   * 台帳の変更を SQL にする。順番は予約が先（受信箱・待ち・卓が予約を指しているため）。
   * 行どうしは独立しているので、並べ替えても結果は同じ。
   */
  async applyPatch(
    tx: Tx,
    storeId: string,
    patch: readonly PatchOp[],
  ): Promise<void> {
    const store = {
      name: Prisma.raw('store_id'),
      value: Prisma.sql`${storeId}::uuid`,
    };
    const order = (op: PatchOp) => (op.table === 'reservations' ? 0 : 1);
    for (const op of [...patch].sort((a, b) => order(a) - order(b))) {
      if (op.op === 'replace') {
        const [columns, extra] =
          op.table === 'reservation_tables'
            ? [COLUMNS.seats, [store]]
            : [COLUMNS.courseLines, []];
        const id = Prisma.sql`${op.reservationId}::uuid`;
        const contentOf =
          op.table === 'reservation_courses'
            ? await this.courseContents(tx, op.reservationId, patch)
            : null;
        await tx.$executeRaw`DELETE FROM ${table(op.table)} WHERE reservation_id = ${id}`;
        await this.insert(
          tx,
          op.table,
          (op.rows as readonly object[]).map((line) => [
            { name: Prisma.raw('reservation_id'), value: id },
            ...extra,
            ...toCells(columns, line),
            ...(contentOf ? [contentOf(line as CourseLine)] : []),
          ]),
        );
      } else if (op.table === 'store_settings') {
        await this.update(
          tx,
          op.table,
          Prisma.sql`store_id = ${store.value}`,
          toCells(COLUMNS.settings, op.set),
          Prisma.raw('updated_at = now(), lock_no = lock_no + 1'),
        );
      } else if (op.op === 'insert') {
        await this.insert(tx, op.table, [
          [store, ...toCells(ROW_COLUMNS[op.table], op.row)],
        ]);
      } else {
        const where = Prisma.sql`id = ${op.id}::uuid AND store_id = ${store.value}`;
        if (op.op === 'delete') {
          await tx.$executeRaw`DELETE FROM ${table(op.table)} WHERE ${where}`;
        } else {
          await this.update(
            tx,
            op.table,
            where,
            toCells(ROW_COLUMNS[op.table], op.set),
            ['waitlist', 'service_days', 'staff_sections'].includes(op.table)
              ? Prisma.raw('updated_at = now()')
              : null,
          );
        }
      }
    }
  }

  /**
   * 予約した時点のコースの説明文の写し。名前と値段と同じく、前からあるコースは書き換えない
   * （店舗が後でコースの内容を変えても、受けた予約の内容は変わらない）。
   * #2405 重複した予約の統合で引き継いだコースは、引き継ぎ元の予約の写しを使う。
   */
  private async courseContents(
    tx: Tx,
    reservationId: string,
    patch: readonly PatchOp[],
  ) {
    const mergedIds = patch.flatMap((op) =>
      op.table === 'reservations' &&
      op.op === 'update' &&
      readMerged(op.set.cancelReason ?? null)?.id === reservationId
        ? [op.id]
        : [],
    );
    const kept = await tx.reservation_courses.findMany({
      where: { reservation_id: { in: [reservationId, ...mergedIds] } },
      select: {
        reservation_id: true,
        course_id: true,
        name: true,
        content: true,
      },
    });
    return ({ courseId, name }: CourseLine): Cell => {
      const same = kept.filter(
        (row) => row.course_id === courseId && row.name === name,
      );
      const line =
        same.find((row) => row.reservation_id === reservationId) ?? same[0];
      return {
        name: Prisma.raw('content'),
        value: line
          ? Prisma.sql`${line.content}::text`
          : Prisma.sql`(SELECT description FROM booking.courses WHERE id = ${courseId}::uuid)`,
      };
    };
  }

  /** 同じ項目を持つ行をまとめて足す */
  async insert(tx: Tx, name: string, rows: readonly Cell[][]): Promise<void> {
    if (rows.length === 0) return;
    // どの行も同じ項目を持つ（台帳の型から作るため）
    await tx.$executeRaw`
      INSERT INTO ${table(name)} (${list(rows[0].map((cell) => cell.name))})
      VALUES ${list(rows.map((cells) => Prisma.sql`(${list(cells.map((cell) => cell.value))})`))}`;
  }

  private async update(
    tx: Tx,
    name: string,
    where: Json,
    cells: Cell[],
    always: Json | null,
  ): Promise<void> {
    const sets = cells.map((cell) => Prisma.sql`${cell.name} = ${cell.value}`);
    if (always) sets.push(always);
    if (sets.length === 0) return;
    const count = await tx.$executeRaw`
      UPDATE ${table(name)} SET ${list(sets)} WHERE ${where}`;
    if (count !== 1) throw new Error(`LEDGER_ROW_MISSING:${name}`);
  }

  // ---- 履歴と番号 ----

  /** 履歴。予約だけでなく、ブロック・待ち・締め・担当も残す（元に戻すときに要る） */
  async writeEvents(
    tx: Tx,
    storeId: string,
    deviceId: string | null,
    events: readonly LedgerEvent[],
  ): Promise<void> {
    if (events.length === 0) return;
    await tx.reservation_events.createMany({
      data: events.map((event) => ({
        store_id: storeId,
        entity: event.entity,
        ...(event.entity === 'reservation'
          ? { reservation_id: event.entityId }
          : { entity_id: event.entityId }),
        kind: event.kind,
        actor_kind: event.actor.kind,
        actor_id: event.actor.id,
        actor_name: event.actor.name,
        device_id: deviceId,
        batch_id: event.batchId,
        changes: event.changes as Prisma.InputJsonObject,
        occurred_at: new Date(event.occurredMs),
      })),
    });
  }

  /** «元に戻す» の材料 */
  async readBatchEvents(
    tx: Tx,
    storeId: string,
    batchId: string,
  ): Promise<LedgerEvent[]> {
    const rows = await tx.reservation_events.findMany({
      where: { store_id: storeId, batch_id: batchId },
      orderBy: { id: 'asc' },
    });
    return rows.map(toEvent);
  }

  /**
   * 変えようとしている予約を、ほかの人がその後どう変えたか（古い順）。
   * @param options.changes 何回ぶん古いか / options.sinceMs 押した時刻より後に入ったもの
   */
  async readHistory(
    tx: Tx,
    reservationId: string,
    options: { changes: number; sinceMs?: number },
  ): Promise<LedgerEvent[]> {
    if (options.changes === 0 && options.sinceMs === undefined) return [];
    const rows = await tx.reservation_events.findMany({
      where: { reservation_id: reservationId },
      orderBy: { id: 'desc' },
      take: 100,
    });
    return rows
      .filter(
        (row, index) =>
          index < options.changes ||
          (options.sinceMs !== undefined &&
            row.created_at.getTime() > options.sinceMs),
      )
      .reverse()
      .map(toEvent);
  }

  /**
   * #2393 予約の顧客・卓を最後に決めた人。登録のときに決めた値も含む。一度も決めていなければ null。
   * 自動の処理が決めた仮の値と、店舗が選択した値を見分けるために使う
   */
  async readLastActor(
    tx: Tx,
    reservationId: string,
    field: 'guestId' | 'seats',
  ): Promise<Pick<LedgerActor, 'kind' | 'name'> | null> {
    const [row] = await tx.$queryRaw<Pick<LedgerActor, 'kind' | 'name'>[]>`
      SELECT actor_kind AS kind, actor_name AS name FROM booking.reservation_events
      WHERE reservation_id = ${reservationId}::uuid
        AND (jsonb_exists(changes, ${field}) OR changes #>> ARRAY['row', 'to', ${field}] IS NOT NULL)
      ORDER BY id DESC LIMIT 1`;
    return row ?? null;
  }

  /**
   * #2393 未対応の «席の重複» で、この予約とつながっている予約。相手を別の日へ移す操作では、残った側の予約が
   * その日の読み込みに入らず、重複が解消したかを判定できないため、一緒に読み込む
   */
  async readOverlapMates(
    tx: Tx,
    storeId: string,
    reservationIds: readonly string[],
  ): Promise<string[]> {
    if (reservationIds.length === 0) return [];
    const ids = [...reservationIds];
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT m.id FROM booking.inbox_items i
        CROSS JOIN LATERAL (
          SELECT i.reservation_id::text AS id
          UNION ALL SELECT jsonb_array_elements_text(i.payload -> 'reservationIds')) m
      WHERE i.store_id = ${storeId}::uuid AND i.status = 'open' AND i.kind = 'overlap'
        AND jsonb_typeof(i.payload -> 'reservationIds') = 'array'
        AND (i.reservation_id = ANY(${ids}::uuid[]) OR jsonb_exists_any(i.payload -> 'reservationIds', ${ids}::text[]))`;
    return rows.map((row) => row.id);
  }

  async writeChangeLog(
    tx: Tx,
    storeId: string,
    lastSeq: number,
    entries: readonly LoggedChange[],
  ): Promise<number> {
    if (entries.length === 0) return lastSeq;
    await tx.change_log.createMany({
      data: entries.map((entry, index) => ({
        store_id: storeId,
        seq: lastSeq + index + 1,
        entity: entry.entity,
        entity_id: entry.entityId,
        op: entry.op,
        service_date: entry.serviceDate ? new Date(entry.serviceDate) : null,
      })),
    });
    const seq = lastSeq + entries.length;
    await tx.store_sync.update({
      where: { store_id: storeId },
      data: { last_seq: seq },
      select: { store_id: true },
    });
    return seq;
  }

  async readChangeLog(
    tx: Tx,
    storeId: string,
    since: number,
    limit: number,
  ): Promise<ChangeRow[]> {
    const rows = await tx.change_log.findMany({
      where: { store_id: storeId, seq: { gt: since } },
      orderBy: { seq: 'asc' },
      take: limit,
    });
    return rows.map((row) => ({
      seq: Number(row.seq),
      entity: row.entity,
      entityId: row.entity_id,
      op: row.op as ChangeRow['op'],
    }));
  }

  /** 変わった行の «いまの姿» を丸ごと。端末が前の姿を知らなくても当てられる */
  async readRows<T extends LedgerRowTable>(
    tx: Tx,
    storeId: string,
    name: T,
    ids: readonly string[],
  ): Promise<LedgerRows[T][]> {
    if (ids.length === 0) return [];
    const [row] = await tx.$queryRaw<{ rows: LedgerRows[T][] }[]>`
      SELECT ${rowsOf(Prisma.sql`SELECT ${selectList(ROW_COLUMNS[name], 'r')} FROM ${table(name)} r
        WHERE r.store_id = ${storeId}::uuid AND r.id = ANY(${[...ids]}::uuid[])`)} AS rows`;
    return row.rows;
  }

  async readReservations(
    tx: Tx,
    storeId: string,
    ids: readonly string[],
  ): Promise<PatchOp[]> {
    if (ids.length === 0) return [];
    const inside = Prisma.sql`JOIN booking.reservations r ON r.id = x.reservation_id
      WHERE r.store_id = ${storeId}::uuid AND r.id = ANY(${[...ids]}::uuid[])`;
    const [[lines], reservations] = [
      await tx.$queryRaw<
        {
          seats: LedgerStateInput['seats'][number][];
          courses: LedgerStateInput['courseLines'][number][];
        }[]
      >`
        SELECT
          ${rowsOf(Prisma.sql`SELECT x.reservation_id AS "reservationId", ${selectList(COLUMNS.seats, 'x')}
            FROM booking.reservation_tables x ${inside} ORDER BY x.created_at, x.id`)} AS seats,
          ${rowsOf(Prisma.sql`SELECT x.reservation_id AS "reservationId", ${selectList(COLUMNS.courseLines, 'x')}
            FROM booking.reservation_courses x ${inside} ORDER BY x.id`)} AS courses`,
      await this.readRows(tx, storeId, 'reservations', ids),
    ];
    const of = <T extends { reservationId: string }>(rows: T[], id: string) =>
      rows
        .filter((row) => row.reservationId === id)
        .map(({ reservationId: _id, ...row }) => row);
    return reservations.flatMap((reservation): PatchOp[] => [
      { table: 'reservations', op: 'insert', row: reservation },
      {
        table: 'reservation_tables',
        op: 'replace',
        reservationId: reservation.id,
        rows: of(lines.seats, reservation.id),
      },
      {
        table: 'reservation_courses',
        op: 'replace',
        reservationId: reservation.id,
        rows: of(lines.courses, reservation.id),
      },
    ]);
  }
}

export function toEvent(row: reservation_events): LedgerEvent {
  return {
    batchId: row.batch_id ?? '',
    entity: row.entity as LedgerEvent['entity'],
    entityId: (row.reservation_id ?? row.entity_id)!,
    kind: row.kind as LedgerEvent['kind'],
    changes: row.changes as unknown as Record<string, FieldChange>,
    actor: {
      kind: row.actor_kind as LedgerActor['kind'],
      id: row.actor_id,
      name: row.actor_name,
    },
    occurredMs: row.occurred_at.getTime(),
  };
}
