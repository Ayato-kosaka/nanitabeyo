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

/**
 * #2281 1 日分の台帳 → 卓と時間帯の図。
 * `targetId` を指定すると、その予約を強調し、その卓と時間の重なる卓だけを出す（登録・変更の結果）。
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
  const bars = new Map<string, TimelineBar[]>();
  const unassigned: TimelineBar[] = [];
  const shown = reservationsOfDay(state).filter(
    (row) => TONE[row.status] !== null,
  );
  for (const row of shown) {
    const seats = state.seats[row.id] ?? [];
    const range = occupiedRange(state, row);
    const guestName = externalText(row.guestName, 40);
    const toBar = (startMs: number, endMs: number): TimelineBar => {
      const startMinute = minuteOf(state, startMs);
      return {
        startMinute,
        endMinute: startMinute + Math.round((endMs - startMs) / 60_000),
        label: guestName ? `${guestName}様` : '',
        // 幅の狭い画面では氏名が省略されるため、人数は 2 行目に置く
        statusText: `${row.partySize}名・${stateText(row)}`,
        tone: TONE[row.status]!,
        isTarget: row.id === targetId,
      };
    };
    if (seats.length === 0) {
      unassigned.push(toBar(range.startMs, range.endMs));
      continue;
    }
    for (const seat of seats) {
      const list = bars.get(seat.tableId) ?? [];
      list.push(toBar(seat.startMs, seat.endMs));
      bars.set(seat.tableId, list);
    }
  }
  for (const block of Object.values(state.blocks)) {
    if (!block.tableId) continue;
    const startMinute = minuteOf(state, block.startMs);
    const list = bars.get(block.tableId) ?? [];
    list.push({
      startMinute,
      endMinute:
        startMinute + Math.round((block.endMs - block.startMs) / 60_000),
      label: externalText(block.reason, 40) ?? '利用不可',
      statusText: '利用不可',
      tone: 'blocked',
      isTarget: false,
    });
    bars.set(block.tableId, list);
  }

  const tables = Object.values(state.tables)
    .filter((table) => table.isActive || bars.has(table.id))
    .sort((a, b) => a.sortOrder - b.sortOrder || (a.name < b.name ? -1 : 1));
  const rows = [
    ...lanes('未配席', null, unassigned),
    ...pickTables(tables, bars, targetId !== null).flatMap((table) =>
      lanes(
        externalText(table.name, 20) ?? '',
        `${table.minParty}〜${table.maxParty}名`,
        bars.get(table.id) ?? [],
      ),
    ),
  ];
  const visible = targetId
    ? rows.filter((row) => row.label !== '未配席' || hasTarget(row.bars))
    : rows;
  const allBars = visible.flatMap((row) => row.bars);
  const nowMs = Date.now();
  return {
    title: externalText(storeName, 100) ?? '',
    subtitle: `${dateText(state.serviceDate)}・予約 ${shown.length}件・${shown.reduce((sum, row) => sum + row.partySize, 0)}名`,
    ...rangeOf(
      targetId ? targetBars(allBars) : allBars,
      openingOf(state, targetId),
    ),
    nowMinute:
      todayOf(clock) === state.serviceDate ? minuteOf(state, nowMs) : null,
    rows: visible,
  };
}

const hasTarget = (bars: readonly TimelineBar[]) =>
  bars.some((bar) => bar.isTarget);
const targetBars = (bars: readonly TimelineBar[]) => {
  const found = bars.filter((bar) => bar.isTarget);
  return found.length > 0 ? found : bars;
};

/** 1 日の図は営業時間の全体を出す。1 件の図は、その予約の前後だけを出す */
function openingOf(state: LedgerState, targetId: string | null) {
  if (targetId) return null;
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
  isAroundTarget: boolean,
): LedgerTable[] {
  const barsOf = (table: LedgerTable) => bars.get(table.id) ?? [];
  if (isAroundTarget) {
    const own = tables.filter((table) => hasTarget(barsOf(table)));
    const others = tables.filter((table) => !hasTarget(barsOf(table)));
    const picked = new Set(
      [
        ...own,
        ...others.filter((table) => barsOf(table).length > 0),
        ...others,
      ].slice(0, Math.max(own.length, MAX_ROWS_AROUND)),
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
