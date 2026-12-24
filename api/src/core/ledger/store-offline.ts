import { periodsFor } from '@shared/domain/availability';
import type { LedgerState } from '@shared/domain/ledger/types';
import { toInstant } from '@shared/domain/serviceDate';

const MINUTE = 60_000;
/** 端末は 1 分に 1 回は通信する。これだけ通信がなければ «接続が切れている» とみなす */
const SILENT_MS = 5 * MINUTE;
/** これより長く通信のない端末は、保管中か故障中とみなし、監視の対象にしない */
const FORGOTTEN_MS = 24 * 60 * MINUTE;
/** 開店の準備をしている時間から監視する */
const BEFORE_OPEN_MINUTES = 60;
/** 端末が «未送信が何件あるか» を必ず 1 回は知らせてくる時間（知らせは 1 分ごと） */
const REPORTS_WITHIN_MS = 1.5 * MINUTE;
/** 送れない操作を抱えた端末が 1 台あっても、ここまで待てばネットの受付を元に戻す */
const GIVE_UP_WAITING_MS = 15 * MINUTE;

/**
 * #2194 «店の端末がすべて切れている» を見る時間か。
 *
 * 【設計】店が開いている間の、その日の予約だけ。閉店後に端末の画面を消すのは普通のことで、
 * それを «切れた» とみなすと、夜のネット予約が毎晩 1 卓ぶん減る。
 */
export function isWatchedTime(
  state: Pick<
    LedgerState,
    | 'serviceDate'
    | 'timeZone'
    | 'periods'
    | 'overrides'
    | 'isHoliday'
    | 'settings'
  >,
  nowMs: number,
): boolean {
  const today = periodsFor(state.periods, state.serviceDate, state.overrides, {
    isHoliday: state.isHoliday,
    rule: state.settings.holidayRule,
  });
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

/** 店の端末の様子と、受信箱に出ている «端末がすべて切れています» の知らせ */
export type DeviceWatch = {
  lastSeenMs: number | null;
  /** 通信が戻っている端末に、まだ送っていない操作がある */
  hasPending: boolean;
  /** 未対応の知らせ。無ければ null */
  notice: { id: string; backMs: number | null } | null;
};

/**
 * ネットの受付を控えるか。
 *
 * 端末が戻っても、知らせが閉じるまでは控える。戻った瞬間に受付を元へ戻すと、切れている間に電話で受けた予約が
 * 台帳に入る前に、同じ席がネットで埋まる。
 */
export const isGuarded = (watch: DeviceWatch, nowMs: number): boolean =>
  isEveryDeviceSilent(watch.lastSeenMs, nowMs) || watch.notice !== null;

export type WatchStep = 'open' | 'note_back' | 'note_silent' | 'close' | null;

/** 1 分ごとの見回りで、知らせをどうするか */
export function nextWatchStep(
  watch: DeviceWatch,
  isWatched: boolean,
  nowMs: number,
): WatchStep {
  const { notice } = watch;
  if (isEveryDeviceSilent(watch.lastSeenMs, nowMs)) {
    if (!notice) return isWatched ? 'open' : null;
    return notice.backMs === null ? null : 'note_silent';
  }
  if (!notice) return null;
  if (notice.backMs === null) return 'note_back';
  const waitedMs = nowMs - notice.backMs;
  const isSettled = waitedMs >= REPORTS_WITHIN_MS && !watch.hasPending;
  return isSettled || waitedMs >= GIVE_UP_WAITING_MS ? 'close' : null;
}
