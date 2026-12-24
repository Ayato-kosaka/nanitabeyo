import type {
  PartnerReservation,
  PartnerReservationStatus,
  PartnerReservationSummary,
  PartnerTable,
} from '@shared/contracts/partner';
import { tableIdsOf } from '@shared/domain/ledger/select';
import type {
  LedgerState,
  LedgerTable,
  Reservation,
} from '@shared/domain/ledger/types';
import type { PartnerConfig } from './partner-config';
import type { PartnerCaller, TableMap } from './partner-connections';

/** 台帳の卓 → POS の卓 */
export type PosTablesOf = (tableId: string) => string[];
export const posTablesOf = (tableMap: TableMap): PosTablesOf => {
  const byTable = new Map<string, string[]>();
  for (const [posId, tableId] of Object.entries(tableMap)) {
    if (!tableId) continue;
    byTable.set(tableId, [...(byTable.get(tableId) ?? []), posId]);
  }
  return (tableId) => byTable.get(tableId) ?? [];
};

export const instantOf = (ms: number) => new Date(ms).toISOString();

/** 1 件の予約を外へ出す形にするときに要る、台帳の外の値 */
export type ReservationExtras = {
  prepaid: { amount: number; currency: string } | null;
  ticketIds: readonly string[];
};

export function toSummary(
  r: Reservation,
  config: PartnerConfig,
): PartnerReservationSummary {
  return {
    id: r.id,
    starts_at: instantOf(r.startMs),
    party_size: r.partySize,
    guest_name: config.guest.showsName ? r.guestName : null,
    status: r.status as PartnerReservationStatus,
  };
}

export function toReservation(
  r: Reservation,
  {
    tables,
    courses,
  }: {
    tables: readonly { id: string; name: string }[];
    courses: readonly { name: string; quantity: number }[];
  },
  { config, store }: Pick<PartnerCaller, 'config' | 'store'>,
  posTables: PosTablesOf,
  extras: ReservationExtras,
): PartnerReservation {
  const can = (permission: 'guest:read_contact' | 'guest:read_sensitive') =>
    store.permissions.has(permission);
  return {
    id: r.id,
    version: r.lockNo,
    code: r.code,
    status: r.status as PartnerReservationStatus,
    service_date: r.serviceDate,
    starts_at: instantOf(r.startMs),
    ends_at: instantOf(r.endMs),
    party_size: r.partySize,
    tables: tables.map(({ id, name }) => ({
      id,
      name,
      pos_table_ids: posTables(id),
    })),
    courses: courses.map(({ name, quantity }) => ({ name, quantity })),
    prepaid: extras.prepaid,
    // 許されていない項目は、空ではなく項目ごと出さない（«登録が無い» と見分けられるように）
    guest: {
      ...(config.guest.showsName ? { name: r.guestName } : {}),
      ...(can('guest:read_contact') ? { phone: r.guestPhoneE164 } : {}),
      ...(can('guest:read_sensitive')
        ? {
            notes:
              [r.guestRequest, r.staffNote].filter(Boolean).join('\n') || null,
            allergies: [...r.allergies],
          }
        : {}),
    },
    pos_ticket_ids: [...extras.ticketIds],
    updated_at: instantOf(r.updatedMs),
  };
}

const isAt = (range: { startMs: number; endMs: number }, ms: number) =>
  range.startMs <= ms && ms < range.endMs;

/** その卓に «次に来る» 予約。いつからいつまで出すかは店舗の設定で決まる */
export function nextReservation(
  state: LedgerState,
  tableIds: readonly string[],
  { display }: PartnerConfig,
  nowMs: number,
  exceptId?: string,
): Reservation | null {
  const from = nowMs - display.hideAfterStartMinutes * 60_000;
  const until = nowMs + display.lookaheadMinutes * 60_000;
  const [next] = Object.values(state.reservations)
    .filter(
      (r) =>
        r.id !== exceptId &&
        r.status === 'confirmed' &&
        r.startMs >= from &&
        r.startMs <= until &&
        tableIdsOf(state, r.id).some((id) => tableIds.includes(id)),
    )
    .sort((a, b) => a.startMs - b.startMs);
  return next ?? null;
}

export function toTable(
  state: LedgerState,
  table: LedgerTable,
  config: PartnerConfig,
  posTables: PosTablesOf,
  nowMs: number,
): PartnerTable {
  const [current] = Object.values(state.reservations)
    .filter(
      (r) =>
        (r.status === 'seated' || r.status === 'paid') &&
        tableIdsOf(state, r.id).includes(table.id),
    )
    // 相席の卓では、まだ会計していない組を先に
    .sort((a, b) =>
      a.status === b.status
        ? (b.seatedMs ?? 0) - (a.seatedMs ?? 0)
        : a.status === 'seated'
          ? -1
          : 1,
    );
  const isBlocked = Object.values(state.blocks).some(
    (block) =>
      (block.tableId === null || block.tableId === table.id) &&
      isAt(block, nowMs),
  );
  const next = nextReservation(state, [table.id], config, nowMs, current?.id);
  return {
    id: table.id,
    name: table.name,
    area: state.areas.find((area) => area.id === table.areaId)?.name ?? null,
    min_party: table.minParty,
    max_party: table.maxParty,
    pos_table_ids: posTables(table.id),
    state: current
      ? current.status === 'paid'
        ? 'paid'
        : 'occupied'
      : isBlocked
        ? 'blocked'
        : 'vacant',
    current_reservation: current ? toSummary(current, config) : null,
    next_reservation: next && toSummary(next, config),
  };
}
