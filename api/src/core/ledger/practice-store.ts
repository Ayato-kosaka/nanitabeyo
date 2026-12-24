import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  createDemoDays,
  DEMO_STAFF,
  demoId,
  type DemoShop,
  practiceShop,
} from '@shared/domain/ledger/demo';
import { dayRange } from '@shared/domain/ledger/patch';
import { addDays, toServiceTime } from '@shared/domain/serviceDate';
import type { LedgerState } from '@shared/domain/ledger/types';
import { Prisma } from '../../../../shared/prisma/client';
import type { Tx } from '../business/business-transaction';
import { humanCodeFrom } from '../business/secrets';
import { type Cell, COLUMNS, ROW_COLUMNS, toCells } from './ledger-columns';
import { LedgerRepository } from './ledger.repository';

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

const DAYS = { before: 1, after: 7 };
/**
 * #2194 練習用の店の中身。店を作った人が、卓を並べる前に «営業中の姿» を触れるようにする。
 * 手元の起動と結合テストも同じものを使う。
 *
 * 【設計】予約は作り物の行ではなく、画面のお試しと同じ shared/domain/ledger/demo が
 * 本物の判定に 1 件ずつ通して作った 1 日ぶん。ここは DB の行に写すだけ。
 */
@Injectable()
export class PracticeStore {
  constructor(private readonly ledger: LedgerRepository) {}

  /** 卓も予約もまだ無い店に入れる。`is_demo` の店のほかに使わない */
  async fill(
    tx: Tx,
    storeId: string,
    options: { nowMs?: number; daysBefore?: number; daysAfter?: number } = {},
  ): Promise<void> {
    const {
      nowMs = Date.now(),
      daysBefore = DAYS.before,
      daysAfter = DAYS.after,
    } = options;
    const timeZone = 'Asia/Tokyo';
    const { serviceDate } = toServiceTime(new Date(nowMs), timeZone, 29);
    const days = createDemoDays(
      { serviceDate, nowMs, timeZone },
      -daysBefore,
      daysAfter,
    ).map((day) => ownedBy(day, storeId));
    await this.write(tx, storeId, days, ownedBy(DEMO_STAFF, storeId));
  }

  /**
   * 前日から 7 日後までの予約を、いまの卓・コース・営業時間・スタッフに合わせて作る。まだ書かない。
   * 9 日分を 1 件ずつ判定に通すため数秒かかる。店舗の行をロックするトランザクションの外で呼ぶこと。
   */
  async prepare(
    db: Tx,
    storeId: string,
    nowMs = Date.now(),
  ): Promise<LedgerState[]> {
    const head = await this.ledger.readHead(db, storeId);
    const { serviceDate } = toServiceTime(
      new Date(nowMs),
      head.timeZone,
      head.settings.dayEndHour,
    );
    const dates = Array.from(
      { length: DAYS.before + 1 + DAYS.after },
      (_, index) => addDays(serviceDate, index - DAYS.before),
    );
    const structures = await this.ledger.loadDays(db, storeId, dates, 0);
    const staff = await db.staff.findMany({
      where: { store_id: storeId, is_active: true },
      orderBy: { sort_order: 'asc' },
      select: { id: true, name: true },
    });
    const shop = shopOf(storeId, structures, staff);
    const { timeZone } = head;
    return createDemoDays(
      { serviceDate, nowMs, timeZone, shop },
      -DAYS.before,
      DAYS.after,
    ).map((day) => (staff.length > 0 ? day : withoutStaff(day)));
  }

  /**
   * `prepare` で作った予約に入れ替える。最初の日より前の予約は、来店の記録として残す。確定したら `announce` を呼ぶこと。
   *
   * ⚠️ 予約を削除するため、`is_demo` の店舗のほかは断る。呼ぶ側の条件だけに頼らない。
   */
  async replace(
    tx: Tx,
    storeId: string,
    days: readonly LedgerState[],
  ): Promise<number> {
    const seq = await this.ledger.lockStore(tx, storeId);
    const store = await tx.stores.findUnique({
      where: { id: storeId },
      select: { is_demo: true },
    });
    if (!store?.is_demo) throw new Error('PRACTICE_STORE_ONLY');

    await this.clearFrom(tx, storeId, days[0]);
    const kept = await tx.reservations.findMany({
      where: { store_id: storeId },
      select: { code: true },
    });
    const written = new Set<string>();
    const codes = new Set(kept.map(({ code }) => code));
    for (const day of days) {
      await this.writeDay(tx, storeId, day, written, codes);
    }
    // 端末は、変更の一覧ではなく 1 日分をまとめて取り直す
    return this.ledger.writeChangeLog(tx, storeId, seq, [
      { entity: 'table', entityId: storeId, op: 'upsert', serviceDate: null },
    ]);
  }

  /** その日以降の予約・待ち・使用停止・担当・締め・受信箱を削除する */
  private async clearFrom(
    tx: Tx,
    storeId: string,
    first: LedgerState,
  ): Promise<void> {
    const store_id = storeId;
    const from = { gte: new Date(first.serviceDate) };
    const start = { gt: new Date(dayRange(first).startMs) };
    const reservations = {
      store_id,
      OR: [{ service_date: from }, { end_at: start }],
    };
    await tx.coupon_redemptions.deleteMany({ where: { reservations } });
    await tx.inbox_items.deleteMany({ where: { store_id } });
    await tx.waitlist.deleteMany({ where: { store_id, service_date: from } });
    await tx.reservations.deleteMany({ where: reservations });
    await tx.table_blocks.deleteMany({ where: { store_id, end_at: start } });
    await tx.staff_sections.deleteMany({
      where: { store_id, service_date: from },
    });
    await tx.service_days.deleteMany({
      where: { store_id, service_date: from },
    });
  }

  /** 作り終えた台帳を、日付の順に書く。店の設定は 1 日目のもの、店長はスタッフの先頭 */
  async write(
    tx: Tx,
    storeId: string,
    days: readonly LedgerState[],
    staff: readonly { id: string; name: string }[],
  ): Promise<void> {
    await this.writeStructure(tx, storeId, days[0], staff);
    const written = new Set<string>();
    const codes = new Set<string>();
    for (const day of days) {
      await this.writeDay(tx, storeId, day, written, codes);
    }
  }

  private async writeStructure(
    tx: Tx,
    storeId: string,
    state: LedgerState,
    staff: readonly { id: string; name: string }[],
  ): Promise<void> {
    const store = cell('store_id', Prisma.sql`${storeId}::uuid`);
    const rows = (columns: object, items: readonly object[]) =>
      items.map((item) => [store, ...toCells(columns, item)]);
    await this.ledger.applyPatch(tx, storeId, [
      { table: 'store_settings', op: 'update', set: state.settings },
    ]);
    await tx.staff.createMany({
      data: staff.map(({ id, name }, index) => ({
        id,
        store_id: storeId,
        name,
        role: index === 0 ? 'manager' : 'staff',
        sort_order: index,
      })),
    });
    await this.ledger.insert(tx, 'areas', rows(COLUMNS.areas, state.areas));
    await this.ledger.insert(
      tx,
      'seat_types',
      rows(COLUMNS.seatTypes, state.seatTypes),
    );
    await this.ledger.insert(
      tx,
      'tables',
      rows(COLUMNS.tables, Object.values(state.tables)),
    );
    await this.ledger.insert(
      tx,
      'table_groups',
      rows(
        COLUMNS.groups,
        state.groups.map(({ tableIds: _members, ...group }) => group),
      ),
    );
    await tx.table_group_members.createMany({
      data: state.groups.flatMap((group) =>
        group.tableIds.map((tableId) => ({
          group_id: group.id,
          table_id: tableId,
        })),
      ),
    });
    await this.ledger.insert(
      tx,
      'service_periods',
      rows(
        COLUMNS.periods,
        state.periods.map((period) => ({ startMinutes: [], ...period })),
      ),
    );
    await this.ledger.insert(
      tx,
      'duration_rules',
      rows(COLUMNS.durationRules, state.durationRules),
    );
    await this.ledger.insert(
      tx,
      'courses',
      rows(COLUMNS.courses, Object.values(state.courses)),
    );
  }

  private async writeDay(
    tx: Tx,
    storeId: string,
    state: LedgerState,
    written: Set<string>,
    codes: Set<string>,
  ): Promise<void> {
    const store = cell('store_id', Prisma.sql`${storeId}::uuid`);
    // 深夜にまたがる予約は 2 日ぶんの台帳に出てくる
    const fresh = <T extends { id: string }>(
      rows: Readonly<Record<string, T>>,
    ) =>
      Object.values(rows).filter(({ id }) => {
        if (written.has(id)) return false;
        written.add(id);
        return true;
      });
    const reservations = fresh(state.reservations).map((row) => {
      let { code, externalId } = row;
      for (let n = 0; codes.has(code); n++) {
        code = humanCodeFrom(`${row.id}:${n}`, 6);
      }
      codes.add(code);
      // 提携サイトの予約番号も、日付違いで同じものが出てくる
      if (externalId) externalId = `${externalId}-${row.serviceDate}`;
      return { ...row, code, externalId };
    });
    const ofReservations = (
      lines: Readonly<Record<string, readonly object[]>>,
      columns: object,
      extra: readonly Cell[] = [],
    ) =>
      reservations.flatMap(({ id }) =>
        (lines[id] ?? []).map((line) => [
          cell('reservation_id', Prisma.sql`${id}::uuid`),
          ...extra,
          ...toCells(columns, line),
        ]),
      );
    await this.ledger.insert(
      tx,
      'reservations',
      reservations.map((row) => [
        store,
        ...toCells(ROW_COLUMNS.reservations, row),
      ]),
    );
    await this.ledger.insert(
      tx,
      'reservation_tables',
      ofReservations(state.seats, COLUMNS.seats, [store]),
    );
    await this.ledger.insert(
      tx,
      'reservation_courses',
      ofReservations(state.courseLines, COLUMNS.courseLines),
    );
    const others = {
      table_blocks: fresh(state.blocks),
      waitlist: fresh(state.waitlist),
      staff_sections: fresh(state.sections),
      service_days: state.day ? fresh({ day: state.day }) : [],
      inbox_items: fresh(state.inbox),
    } as const;
    for (const [table, rows] of Object.entries(others)) {
      await this.ledger.insert(
        tx,
        table,
        rows.map((row) => [
          store,
          ...toCells(ROW_COLUMNS[table as keyof typeof others], row),
        ]),
      );
    }
  }
}

const cell = (name: string, value: Prisma.Sql): Cell => ({
  name: Prisma.raw(name),
  value,
});

/** 練習用の店舗の «客の入り方» を、いまの卓・コース・スタッフに合わせる。削除されたものは使わない */
function shopOf(
  storeId: string,
  structures: readonly LedgerState[],
  staff: readonly { id: string; name: string }[],
): DemoShop {
  const [store] = structures;
  const own = (id: string) => ownId(storeId, id);
  const courseOf = (id?: string) => {
    const course = id ? store.courses[own(id)] : undefined;
    return course?.isActive ? course : undefined;
  };
  const seatTypeOf = (id?: string) =>
    store.seatTypes.find((type) => id && type.id === own(id))?.id;
  const tableOf = (id: string) => {
    const table = store.tables[own(id)];
    return table?.isActive ? [table.id] : [];
  };
  const { usualCourse, block } = practiceShop;
  const blocked = block ? tableOf(block.tableId)[0] : undefined;
  return {
    ...practiceShop,
    empty: ({ serviceDate }) => ({
      ...structures.find((day) => day.serviceDate === serviceDate)!,
      reservations: {},
      seats: {},
      courseLines: {},
      blocks: {},
      waitlist: {},
      sections: {},
      inbox: {},
      day: null,
    }),
    staff: staff.length > 0 ? staff : [NOBODY],
    idOf: (name) => own(demoId(name)),
    featured: (serviceDate) =>
      practiceShop.featured(serviceDate).map((wish) => ({
        ...wish,
        course: courseOf(wish.course?.id),
        seatTypeId: seatTypeOf(wish.seatTypeId),
      })),
    usualCourse: {
      lunch: courseOf(usualCourse.lunch?.id),
      dinner: courseOf(usualCourse.dinner?.id),
    },
    counterSeatTypeId: seatTypeOf(practiceShop.counterSeatTypeId),
    sections: practiceShop.sections
      .slice(0, staff.length)
      .map((tableIds) => tableIds.flatMap(tableOf))
      .filter((tableIds) => tableIds.length > 0),
    block: block && blocked ? { ...block, tableId: blocked } : undefined,
  };
}

/** スタッフを 1 人も登録していない店舗では、受けた人と担当を空にする */
const NOBODY = { id: '', name: '' };
const withoutStaff = (day: LedgerState): LedgerState =>
  JSON.parse(
    JSON.stringify(day, (_key, value: unknown) =>
      value === NOBODY.id ? null : value,
    ),
  ) as LedgerState;

/** お試しの行は、どこで作っても同じ ID を持つ。店ごとに別の ID へ写す（同じ DB に何店でも作れるように） */
function ownId(storeId: string, id: string): string {
  const hex = createHash('sha256').update(`${storeId}:${id}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
function ownedBy<T>(value: T, storeId: string): T {
  const ids = new Map<string, string>();
  const text = JSON.stringify(value).replace(UUID, (id) => {
    const own = ids.get(id) ?? ownId(storeId, id);
    ids.set(id, own);
    return own;
  });
  return JSON.parse(text) as T;
}
