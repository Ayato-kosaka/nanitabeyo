import { periodsFor } from '@shared/domain/availability';
import {
  minuteOf,
  occupiedRange,
  reservationsOfDay,
} from '@shared/domain/ledger/select';
import type {
  LedgerState,
  LedgerTable,
  Reservation,
} from '@shared/domain/ledger/types';
import type { ReservationStatus } from '@shared/domain/reservationStatus';
import { dateText, externalText, STATUS_TEXT, todayOf } from '../server/texts';
import {
  isOverlapping,
  rangeOf,
  type Timeline,
  type TimelineBar,
  type TimelineRow,
} from '../server/timeline';

/** 図に出す行の上限。これを超える店舗では、予約のある卓だけを出す */
const MAX_ROWS = 60;
/** 1 件の予約を示すときに、一緒に出す卓の数 */
const MAX_ROWS_AROUND = 8;

const TONE: Readonly<Record<ReservationStatus, TimelineBar['tone'] | null>> = {
  hold: 'pending',
  requested: 'pending',
  confirmed: 'confirmed',
  seated: 'seated',
  paid: 'seated',
  left: 'done',
  cancelled: null,
  no_show: null,
  deleted: null,
};

/** 状態の表示。到着は «来店前» のままの行に時刻だけが入る */
export const stateText = (
  reservation: Pick<Reservation, 'status' | 'arrivedMs'>,
): string =>
  reservation.status === 'confirmed' && reservation.arrivedMs !== null
    ? '到着済み'
    : STATUS_TEXT[reservation.status];

type Span = Pick<TimelineBar, 'startMinute' | 'endMinute'>;

/**
 * #2281 1 日分の台帳 → 卓と時間帯の図。
 * `targetId` を指定すると、その予約を強調し、その前後の時間帯と、関係する卓だけを出す（登録・変更の結果）。
 *
 * 【設計】表示する時間帯は、対象の予約だけから先に決める。ほかの予約から決めると、昼と夜の両方に予約がある日や、
 * 対象がキャンセル済みの場合に 1 日分の幅になり、対象の予約が画面の外に出る。
 */
export function storeTimeline(
  state: LedgerState,
  storeName: string,
  targetId: string | null = null,
): Timeline {
  const clock = {
    timeZone: state.timeZone,
    dayEndHour: state.settings.dayEndHour,
  };
  const spanOf = (startMs: number, endMs: number): Span => {
    const startMinute = minuteOf(state, startMs);
    return {
      startMinute,
      endMinute: startMinute + Math.round((endMs - startMs) / 60_000),
    };
  };
  const target = targetId ? state.reservations[targetId] : undefined;
  const occupied = target && occupiedRange(state, target);
  const focus = occupied && spanOf(occupied.startMs, occupied.endMs);
  const around = focus && rangeOf([focus]);

  const bars = new Map<string, TimelineBar[]>();
  const unassigned: TimelineBar[] = [];
  const add = (tableId: string | null, bar: TimelineBar) => {
    if (around && !isOverlapping(bar, around)) return;
    if (tableId === null) unassigned.push(bar);
    else bars.set(tableId, [...(bars.get(tableId) ?? []), bar]);
  };
  const shown = reservationsOfDay(state).filter(
    (row) => TONE[row.status] !== null,
  );
  for (const row of shown) {
    const seats = state.seats[row.id] ?? [];
    const range = occupiedRange(state, row);
    const guestName = externalText(row.guestName, 40);
    const toBar = (startMs: number, endMs: number): TimelineBar => ({
      ...spanOf(startMs, endMs),
      label: guestName ? `${guestName}様` : '',
      // 幅の狭い画面では氏名が省略されるため、人数は 2 行目に置く
      statusText: `${row.partySize}名・${stateText(row)}`,
      tone: TONE[row.status]!,
      isTarget: row.id === targetId,
    });
    if (seats.length === 0) add(null, toBar(range.startMs, range.endMs));
    for (const seat of seats) {
      add(seat.tableId, toBar(seat.startMs, seat.endMs));
    }
  }
  for (const block of Object.values(state.blocks)) {
    if (!block.tableId) continue;
    add(block.tableId, {
      ...spanOf(block.startMs, block.endMs),
      label: externalText(block.reason, 40) ?? '利用不可',
      statusText: '利用不可',
      tone: 'blocked',
      isTarget: false,
    });
  }

  const tables = Object.values(state.tables)
    .filter((table) => table.isActive || bars.has(table.id))
    .sort((a, b) => a.sortOrder - b.sortOrder || (a.name < b.name ? -1 : 1));
  const rows = [
    ...lanes('未配席', null, unassigned),
    ...pickTables(tables, bars, focus).flatMap((table) =>
      lanes(
        externalText(table.name, 20) ?? '',
        `${table.minParty}〜${table.maxParty}名`,
        bars.get(table.id) ?? [],
      ),
    ),
  ];
  const visible = target
    ? rows.filter((row) => row.label !== '未配席' || hasTarget(row.bars))
    : rows;
  const nowMs = Date.now();
  return {
    title: externalText(storeName, 100) ?? '',
    subtitle: `${dateText(state.serviceDate)}・予約 ${shown.length}件・${shown.reduce((sum, row) => sum + row.partySize, 0)}名`,
    ...(around ??
      rangeOf(
        visible.flatMap((row) => row.bars),
        openingOf(state),
      )),
    nowMinute:
      todayOf(clock) === state.serviceDate ? minuteOf(state, nowMs) : null,
    rows: visible,
  };
}

const hasTarget = (bars: readonly TimelineBar[]) =>
  bars.some((bar) => bar.isTarget);

/** 1 日の図に出す、営業時間の全体 */
function openingOf(state: LedgerState): Span | null {
  const periods = periodsFor(
    state.periods,
    state.serviceDate,
    state.overrides,
    { isHoliday: state.isHoliday, rule: state.settings.holidayRule },
  );
  if (periods.length === 0) return null;
  return {
    startMinute: Math.min(...periods.map((period) => period.startMinute)),
    endMinute: Math.max(...periods.map((period) => period.endMinute)),
  };
}

function pickTables(
  tables: readonly LedgerTable[],
  bars: ReadonlyMap<string, readonly TimelineBar[]>,
  focus: Span | undefined,
): LedgerTable[] {
  const barsOf = (table: LedgerTable) => bars.get(table.id) ?? [];
  if (focus) {
    // 対象の卓 → 対象と同じ時間に使用中の卓 → 前後に使用する卓 → 空いている卓
    const rankOf = (table: LedgerTable) => {
      const own = barsOf(table);
      if (hasTarget(own)) return 0;
      if (own.some((bar) => isOverlapping(bar, focus))) return 1;
      return own.length > 0 ? 2 : 3;
    };
    const ranked = tables
      .map((table) => ({ table, rank: rankOf(table) }))
      .sort((a, b) => a.rank - b.rank);
    const ownCount = ranked.filter(({ rank }) => rank === 0).length;
    const picked = new Set(
      ranked
        .slice(0, Math.max(ownCount, MAX_ROWS_AROUND))
        .map(({ table }) => table),
    );
    return tables.filter((table) => picked.has(table));
  }
  if (tables.length <= MAX_ROWS) return [...tables];
  return tables.filter((table) => barsOf(table).length > 0).slice(0, MAX_ROWS);
}

/** 相席の卓・未配席では時間が重なる。重ならない並びに分けて、行を足す */
function lanes(
  label: string,
  note: string | null,
  bars: readonly TimelineBar[],
): TimelineRow[] {
  if (bars.length === 0)
    return label === '未配席' ? [] : [{ label, note, bars: [] }];
  const rows: TimelineBar[][] = [];
  for (const bar of [...bars].sort((a, b) => a.startMinute - b.startMinute)) {
    const free = rows.find((row) => row.at(-1)!.endMinute <= bar.startMinute);
    if (free) free.push(bar);
    else rows.push([bar]);
  }
  return rows.map((row) => ({ label, note, bars: row }));
}
