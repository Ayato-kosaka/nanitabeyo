import type { LiveMeter, LiveUsage } from './protocol';

/** `voice.provider_rates` の 1 行。amount は通貨の主単位 */
export type ProviderRate = {
  meter: string;
  unit: string;
  amount: number;
  currency: string;
  /** YYYY-MM-DD */
  effectiveFrom: string;
};
export const RATE_UNITS = { tokens: '1m_tokens', minutes: 'minute' } as const;

export const addUsage = (a: LiveUsage, b: LiveUsage): LiveUsage => {
  const total = { ...a };
  for (const [meter, count] of Object.entries(b)) {
    total[meter as LiveMeter] = (total[meter as LiveMeter] ?? 0) + count;
  }
  return total;
};

/**
 * 通話 1 本の費用。使った項目のどれかに単価が無い・通貨がそろわないときは null
 * （安く見える数字を出すより、«まだ分からない» と残すほうがよい）。
 */
export function costOf(
  used: { usage: LiveUsage; minutes: number },
  rates: readonly ProviderRate[],
  date: string,
): { costMilli: number; currency: string } | null {
  const current = new Map<string, ProviderRate>();
  for (const rate of [...rates].sort((a, b) =>
    a.effectiveFrom < b.effectiveFrom ? -1 : 1,
  )) {
    if (rate.effectiveFrom <= date) current.set(rate.meter, rate);
  }
  const counts = Object.entries(used.usage).filter(([, count]) => count > 0);
  if (
    counts.length === 0 ||
    counts.some(([meter]) => current.get(meter)?.unit !== RATE_UNITS.tokens)
  )
    return null;
  const call = current.get('call');
  const lines = counts.map(([meter, count]) => ({
    rate: current.get(meter)!,
    quantity: count / 1_000_000,
  }));
  if (call?.unit === RATE_UNITS.minutes)
    lines.push({ rate: call, quantity: used.minutes });
  const currencies = new Set(lines.map(({ rate }) => rate.currency));
  if (currencies.size !== 1) return null;
  const total = lines.reduce(
    (sum, { rate, quantity }) => sum + rate.amount * quantity,
    0,
  );
  const { currency } = lines[0].rate;
  return { costMilli: toMilli(total, currency), currency };
}

/** 通貨の主単位（円・ドル）の額を、`voice.calls.cost_milli` の単位（最小通貨単位の 1/1000）に直す */
export function toMilli(amount: number, currency: string): number {
  const { maximumFractionDigits = 2 } = new Intl.NumberFormat('en', {
    style: 'currency',
    currency,
  }).resolvedOptions();
  return Math.ceil(amount * 10 ** maximumFractionDigits * 1000);
}
