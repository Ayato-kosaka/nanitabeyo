import type { LedgerState } from '@shared/domain/ledger/types';
import { toInstant, dayOfWeek } from '@shared/domain/serviceDate';

/** 端末は 1 分に 1 回は来る。これだけ来なければ «切れている» とみなす */
const SILENT_MS = 5 * 60_000;
/** これより長く来ていない端末は、しまってある・壊れた端末。見張りの対象にしない */
const FORGOTTEN_MS = 24 * 60 * 60_000;
/** 開店の支度をしている時間から見張る */
const BEFORE_OPEN_MINUTES = 60;

/**
 * #2194 «店の端末がすべて切れている» を見る時間か。
 *
 * 【設計】店が開いている間の、その日の予約だけ。閉店後に端末の画面を消すのは普通のことで、
 * それを «切れた» とみなすと、夜のネット予約が毎晩 1 卓ぶん減る。
 */
export function isWatchedTime(
  state: Pick<LedgerState, 'serviceDate' | 'timeZone' | 'periods'>,
  nowMs: number,
): boolean {
  const weekday = dayOfWeek(state.serviceDate);
  const today = state.periods.filter((period) =>
    period.daysOfWeek.includes(weekday),
  );
  if (today.length === 0) return false;
  const at = (minute: number) =>
    toInstant(state.serviceDate, minute, state.timeZone).getTime();
  const opens = Math.min(...today.map((period) => period.startMinute));
  const closes = Math.max(...today.map((period) => period.endMinute));
  return nowMs >= at(opens - BEFORE_OPEN_MINUTES) && nowMs < at(closes);
}

/** @param lastSeenMs 止めていない端末のうち、最後に来た時刻。端末が 1 台も無ければ null */
export function isEveryDeviceSilent(
  lastSeenMs: number | null,
  nowMs: number,
): boolean {
  if (lastSeenMs === null) return false;
  const silentMs = nowMs - lastSeenMs;
  return silentMs >= SILENT_MS && silentMs < FORGOTTEN_MS;
}
