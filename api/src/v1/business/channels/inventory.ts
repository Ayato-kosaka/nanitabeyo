import type { ChannelInventory } from '@shared/contracts/channels';
import { slotsOf } from '@shared/domain/ledger/select';
import type { LedgerState } from '@shared/domain/ledger/types';

type SlotStock = {
  startMs: number;
  remaining: number;
  minParty: number;
  maxParty: number;
};
export type InventoryOptions = {
  nowMs: number;
  isStoreOffline?: boolean;
  /** 席の種類 → 相手の番号 */
  externalIds: ReadonlyMap<string, string>;
};

/**
 * #2194 サイトに出す «あと何組»。席の種類 × 時刻ごと。
 *
 * 【設計】数え方は店のネット予約と同じ（取り置き・同時刻の上限・止めた時間が同じに効く）。
 * 違うのは «自分のページで受けるか» の切り替えだけで、サイトは接続のほうで止める。
 */
export function inventoryOf(
  state: LedgerState,
  { nowMs, isStoreOffline, externalIds }: InventoryOptions,
): ChannelInventory {
  const { serviceDate, seq, settings } = state;
  const open = { ...state, settings: { ...settings, webEnabled: true } };
  const seatTypes = state.seatTypes.flatMap((seatType) => {
    const parties = partySizesOf(state, seatType.id);
    if (parties.length === 0) return [];
    const slots = new Map<number, SlotStock>();
    for (const partySize of parties) {
      const found = slotsOf(open, {
        nowMs,
        channel: 'media',
        partySize,
        seatTypeId: seatType.id,
        isStoreOffline,
      });
      for (const slot of found.slots) {
        const { startMs, isAvailable, remainingTables } = slot;
        const stock = slots.get(startMs) ?? {
          startMs,
          remaining: 0,
          minParty: 0,
          maxParty: 0,
        };
        if (isAvailable) {
          // 動かせば入る席は、動かさずに使える卓が 0 でも 1 組は受けられる
          stock.remaining = Math.max(stock.remaining, remainingTables, 1);
          stock.minParty ||= partySize;
          stock.maxParty = partySize;
        }
        slots.set(startMs, stock);
      }
    }
    return [
      {
        seatTypeId: seatType.id,
        externalId: externalIds.get(seatType.id) ?? null,
        slots: [...slots.values()].sort((a, b) => a.startMs - b.startMs),
      },
    ];
  });
  return {
    serviceDate,
    seq,
    isClosed: seatTypes.every(({ slots }) => slots.length === 0),
    seatTypes,
  };
}

/** 全部の人数では重いので、入る卓が変わる人数だけを試す（小さい順） */
function partySizesOf(state: LedgerState, seatTypeId: string): number[] {
  const { webMinParty, webMaxParty } = state.settings;
  const tables = Object.values(state.tables).filter(
    (table) => table.isActive && table.seatTypeId === seatTypeId,
  );
  if (tables.length === 0) return [];
  const ids = new Set(tables.map((table) => table.id));
  const groups = state.groups.filter((group) =>
    group.tableIds.every((id) => ids.has(id)),
  );
  const sizes = [...tables, ...groups].flatMap((unit) => [
    unit.minParty,
    Math.min(unit.maxParty, webMaxParty),
  ]);
  return [...new Set([webMinParty, ...sizes])]
    .filter((size) => size >= webMinParty && size <= webMaxParty)
    .sort((a, b) => a - b);
}

export const closedInventory = (
  serviceDate: string,
  seq: number,
): ChannelInventory => ({ serviceDate, seq, isClosed: true, seatTypes: [] });
