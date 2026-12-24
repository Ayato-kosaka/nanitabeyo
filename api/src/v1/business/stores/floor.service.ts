import { Injectable } from '@nestjs/common';
import type {
  FloorArea,
  FloorGroup,
  floorInput,
  FloorSeatType,
  FloorTable,
  StoreFloor,
} from '@shared/contracts/stores';
import type { z } from 'zod';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import { LedgerWriter } from '../../../core/ledger';
import { revisionOf } from './store-values';

type Input = z.output<typeof floorInput>;
type Rows = Omit<Input, 'revision'>;

/**
 * #2194 卓とフロア。画面にある全部を 1 回で保存する。
 *
 * 【設計】1 卓ずつの API にすると、並べ替えの途中で切れたときに «半分だけ動いた店» が残る。
 * 全部を 1 つのトランザクションで入れ替え、ほかの人の変更とは `revision` で見分ける。
 */
@Injectable()
export class FloorService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerWriter,
    private readonly audit: AuditService,
  ) {}

  async read(store: StoreContext): Promise<StoreFloor> {
    const rows = await this.readRows(this.transaction.db, store.storeId);
    return {
      revision: revisionOf(rows),
      ...rows,
      upcoming: Object.fromEntries(
        await this.countUpcoming(this.transaction.db, store.storeId),
      ),
    };
  }

  async save(store: StoreContext, input: Input): Promise<StoreFloor> {
    const { storeId } = store;
    const seq = await this.transaction.run(
      async (tx) => {
        const changed = await this.ledger.noteStructureChange(
          tx,
          storeId,
          'table',
          storeId,
        );
        const before = await this.readRows(tx, storeId);
        if (revisionOf(before) !== input.revision) {
          throw conflict('EDITED_BY_OTHERS');
        }
        await this.assertNoReservations(tx, storeId, before, input);
        await this.write(tx, storeId, before, input);
        await this.audit.record(tx, {
          organizationId: store.organizationId,
          storeId,
          action: 'store.floor_changed',
          targetType: 'store',
          targetId: storeId,
          detail: {
            areas: input.areas.length,
            tables: input.tables.filter((table) => table.isActive).length,
            groups: input.groups.length,
          },
        });
        return changed;
      },
      { timeoutMs: 15_000 },
    );
    this.ledger.announce(storeId, seq);
    return this.read(store);
  }

  async readRows(tx: Tx, storeId: string): Promise<Rows> {
    const order = [{ sort_order: 'asc' as const }, { id: 'asc' as const }];
    const [areas, seatTypes, tables, groups] = await Promise.all([
      tx.areas.findMany({ where: { store_id: storeId }, orderBy: order }),
      tx.seat_types.findMany({ where: { store_id: storeId }, orderBy: order }),
      tx.tables.findMany({ where: { store_id: storeId }, orderBy: order }),
      tx.table_groups.findMany({
        where: { store_id: storeId, is_active: true },
        orderBy: [{ priority: 'asc' }, { id: 'asc' }],
        include: { table_group_members: { orderBy: { table_id: 'asc' } } },
      }),
    ]);
    return {
      areas: areas.map((area) => ({
        id: area.id,
        name: area.name,
        width: area.width,
        height: area.height,
        decorations: area.decorations as FloorArea['decorations'],
      })),
      seatTypes: seatTypes.map((type) => ({
        id: type.id,
        name: type.name,
        kind: type.kind as FloorSeatType['kind'],
        isWebVisible: type.is_web_visible,
        isSmoking: type.is_smoking,
      })),
      tables: tables.map((table) => ({
        id: table.id,
        areaId: table.area_id,
        seatTypeId: table.seat_type_id,
        name: table.name,
        minParty: table.min_party,
        maxParty: table.max_party,
        earlyMinParty: table.early_min_party,
        priority: table.priority,
        isShared: table.is_shared,
        isWebSellable: table.is_web_sellable,
        isActive: table.is_active,
        posX: table.pos_x,
        posY: table.pos_y,
        width: table.width,
        height: table.height,
        rotation: table.rotation,
        shape: table.shape as FloorTable['shape'],
      })),
      groups: groups.map(
        (group): FloorGroup => ({
          id: group.id,
          name: group.name,
          tableIds: group.table_group_members.map((member) => member.table_id),
          minParty: group.min_party,
          maxParty: group.max_party,
        }),
      ),
    };
  }

  async write(
    tx: Tx,
    storeId: string,
    before: Rows,
    next: Rows,
  ): Promise<void> {
    const mine = { store_id: storeId };
    await this.writeAreas(tx, storeId, before.areas, next.areas);
    await this.writeSeatTypes(tx, storeId, before.seatTypes, next.seatTypes);
    // 組は、消える卓を指したままにしない。いつもの優先順は画面に出さないので写しておく
    const priorities = new Map(
      (
        await tx.table_groups.findMany({
          where: mine,
          select: { id: true, priority: true },
        })
      ).map((group) => [group.id, group.priority]),
    );
    await tx.table_groups.deleteMany({ where: mine });
    await this.writeTables(tx, storeId, before.tables, next);
    await tx.table_groups.createMany({
      data: next.groups.map((group) => ({
        id: group.id,
        store_id: storeId,
        name: group.name,
        min_party: group.minParty,
        max_party: group.maxParty,
        priority: priorities.get(group.id) ?? 100,
      })),
    });
    await tx.table_group_members.createMany({
      data: next.groups.flatMap((group) =>
        group.tableIds.map((id) => ({ group_id: group.id, table_id: id })),
      ),
    });
    const keptAreas = next.areas.map((area) => area.id);
    await tx.areas.deleteMany({ where: { ...mine, id: { notIn: keptAreas } } });
    const keptTypes = next.seatTypes.map((type) => type.id);
    await tx.seat_types.deleteMany({
      where: { ...mine, id: { notIn: keptTypes }, tables: { none: {} } },
    });
  }

  private async writeAreas(
    tx: Tx,
    storeId: string,
    before: readonly FloorArea[],
    next: readonly FloorArea[],
  ): Promise<void> {
    const known = new Set(before.map((area) => area.id));
    for (const [index, area] of next.entries()) {
      const data = {
        name: area.name,
        width: area.width,
        height: area.height,
        decorations: area.decorations,
        sort_order: index,
        updated_at: new Date(),
      };
      if (known.has(area.id)) {
        await tx.areas.update({ where: { id: area.id }, data });
      } else {
        await tx.areas.create({
          data: { id: area.id, store_id: storeId, ...data },
        });
      }
    }
  }

  private async writeSeatTypes(
    tx: Tx,
    storeId: string,
    before: readonly FloorSeatType[],
    next: readonly FloorSeatType[],
  ): Promise<void> {
    const old = new Map(before.map((type) => [type.id, type]));
    const kept = new Set(next.map((type) => type.id));
    // 名前の入れ替え（A⇄B）や、消した種類と同じ名前の付け直しが、途中で重ならないように先に退ける
    for (const type of before) {
      const renamed = next.find((item) => item.id === type.id)?.name;
      if (kept.has(type.id) && renamed === type.name) continue;
      await tx.seat_types.update({
        where: { id: type.id },
        data: { name: `~${type.id}` },
      });
    }
    for (const [index, type] of next.entries()) {
      const data = {
        name: type.name,
        kind: type.kind,
        is_web_visible: type.isWebVisible,
        is_smoking: type.isSmoking,
        sort_order: index,
        updated_at: new Date(),
      };
      if (old.has(type.id)) {
        await tx.seat_types.update({ where: { id: type.id }, data });
      } else {
        await tx.seat_types.create({
          data: { id: type.id, store_id: storeId, ...data },
        });
      }
    }
  }

  private async writeTables(
    tx: Tx,
    storeId: string,
    before: readonly FloorTable[],
    next: Rows,
  ): Promise<void> {
    const old = new Map(before.map((table) => [table.id, table]));
    const kept = new Set(next.tables.map((table) => table.id));
    const removed = before.filter((table) => !kept.has(table.id));
    // 名前の一意は «使っている卓» だけに掛かる。いったん全部外してから付け直すと、入れ替えも通る
    await tx.tables.updateMany({
      where: { store_id: storeId, is_active: true },
      data: { is_active: false },
    });
    if (removed.length > 0) {
      const ids = removed.map((table) => table.id);
      // これまでの予約が指している卓は消せない。«使わない» として残る
      await tx.tables.deleteMany({
        where: {
          store_id: storeId,
          id: { in: ids },
          reservation_tables: { none: {} },
        },
      });
      const typeIds = next.seatTypes.map((type) => type.id);
      if (typeIds.length > 0) {
        await tx.tables.updateMany({
          where: {
            store_id: storeId,
            id: { in: ids },
            seat_type_id: { notIn: typeIds },
          },
          data: { seat_type_id: typeIds[0] },
        });
      }
    }
    for (const [index, table] of next.tables.entries()) {
      const data = {
        area_id: table.areaId,
        seat_type_id: table.seatTypeId,
        name: table.name,
        min_party: table.minParty,
        max_party: table.maxParty,
        early_min_party: table.earlyMinParty,
        priority: table.priority,
        is_shared: table.isShared,
        is_web_sellable: table.isWebSellable,
        is_active: table.isActive,
        pos_x: table.posX,
        pos_y: table.posY,
        width: table.width,
        height: table.height,
        rotation: table.rotation,
        shape: table.shape,
        sort_order: index,
        updated_at: new Date(),
      };
      if (old.has(table.id)) {
        await tx.tables.update({
          where: { id: table.id },
          data: { ...data, lock_no: { increment: 1 } },
          select: { id: true },
        });
      } else {
        await tx.tables.create({
          data: { id: table.id, store_id: storeId, ...data },
          select: { id: true },
        });
      }
    }
  }

  /** 外した卓に予約が残っていると、台帳のどこにも出なくなる。先に別の卓へ動かしてもらう */
  private async assertNoReservations(
    tx: Tx,
    storeId: string,
    before: Rows,
    next: Rows,
  ): Promise<void> {
    const active = new Set(
      next.tables.filter((table) => table.isActive).map((table) => table.id),
    );
    const turnedOff = before.tables.filter(
      (table) => table.isActive && !active.has(table.id),
    );
    if (turnedOff.length === 0) return;
    const upcoming = await this.countUpcoming(tx, storeId);
    const affected = turnedOff.flatMap((table) => {
      const count = upcoming.get(table.id) ?? 0;
      return count > 0 ? [{ name: table.name, count }] : [];
    });
    if (affected.length > 0) {
      throw conflict('RESERVATIONS_AFFECTED', undefined, { tables: affected });
    }
  }

  private async countUpcoming(
    tx: Tx,
    storeId: string,
  ): Promise<Map<string, number>> {
    const rows = await tx.reservation_tables.groupBy({
      by: ['table_id'],
      where: {
        store_id: storeId,
        is_blocking: true,
        end_at: { gt: new Date() },
      },
      _count: { _all: true },
    });
    return new Map(rows.map((row) => [row.table_id, row._count._all]));
  }
}
