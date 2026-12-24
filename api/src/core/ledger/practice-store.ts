import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { createDemoDays, DEMO_STAFF } from '@shared/domain/ledger/demo';
import { toServiceTime } from '@shared/domain/serviceDate';
import type { LedgerState } from '@shared/domain/ledger/types';
import { Prisma } from '../../../../shared/prisma/client';
import type { Tx } from '../business/business-transaction';
import { humanCodeFrom } from '../business/secrets';
import { type Cell, COLUMNS, ROW_COLUMNS, toCells } from './ledger-columns';
import { LedgerRepository } from './ledger.repository';

const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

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
    const { nowMs = Date.now(), daysBefore = 1, daysAfter = 7 } = options;
    const timeZone = 'Asia/Tokyo';
    const { serviceDate } = toServiceTime(new Date(nowMs), timeZone, 29);
    const days = createDemoDays(
      { serviceDate, nowMs, timeZone },
      -daysBefore,
      daysAfter,
    ).map((day) => ownedBy(day, storeId));
    await this.write(tx, storeId, days, ownedBy(DEMO_STAFF, storeId));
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

/** お試しの行は、どこで作っても同じ ID を持つ。店ごとに別の ID へ写す（同じ DB に何店でも作れるように） */
function ownedBy<T>(value: T, storeId: string): T {
  const ids = new Map<string, string>();
  const text = JSON.stringify(value).replace(UUID, (id) => {
    let own = ids.get(id);
    if (!own) {
      const hex = createHash('sha256').update(`${storeId}:${id}`).digest('hex');
      own = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
      ids.set(id, own);
    }
    return own;
  });
  return JSON.parse(text) as T;
}
