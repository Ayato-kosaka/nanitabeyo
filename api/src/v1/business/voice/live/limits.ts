import { toMilli } from './cost';

/**
 * #2194 音声モデルと電話回線を使う上限。
 *
 * 【設計】使った分だけ費用がかかるので、店の操作や同じ相手からの着信がどれだけ重なっても、必ずここで止まる。
 * 上限の値は環境設定が持つ（api/src/core/config/env.ts）。
 */
export type LiveLimits = {
  /** 1 店舗が 1 日に使える件数 */
  callsPerDay: number;
  /** 1 通話の長さ */
  callMinutes: number;
  /** 全店舗の合計で、1 か月に使える分数 */
  minutesPerMonth: number;
  /** 全店舗の合計で、1 か月に使える費用（通貨の主単位）。null は分数だけで止める */
  costPerMonth: { amount: number; currency: string } | null;
};
export type LiveUse = {
  callsToday: number;
  /** いま話している通話は、最長まで話すものとして入れる */
  minutesThisMonth: number;
  /** 通貨ごとの費用の合計（`voice.calls.cost_milli` の単位） */
  costMilliThisMonth: Readonly<Record<string, number>>;
};
export const LIVE_LIMIT_REASONS = [
  'daily_calls',
  'monthly_minutes',
  'monthly_cost',
] as const;
export type LiveLimitReason = (typeof LIVE_LIMIT_REASONS)[number];

/** もう 1 件始めてよければ null */
export function limitReached(
  use: LiveUse,
  limits: LiveLimits,
): LiveLimitReason | null {
  if (use.callsToday >= limits.callsPerDay) return 'daily_calls';
  if (use.minutesThisMonth + limits.callMinutes > limits.minutesPerMonth)
    return 'monthly_minutes';
  const { costPerMonth } = limits;
  const isOverCost =
    costPerMonth !== null &&
    (use.costMilliThisMonth[costPerMonth.currency] ?? 0) >=
      toMilli(costPerMonth.amount, costPerMonth.currency);
  return isOverCost ? 'monthly_cost' : null;
}
