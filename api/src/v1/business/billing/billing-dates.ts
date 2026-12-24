import { type BillingPeriod, billingPeriodOf } from '@shared/domain/billing';
import { addDays, toInstant, toServiceTime } from '@shared/domain/serviceDate';

/** 請求の暦。店舗がどこにあっても、締めと請求は日本時間 */
export const BILLING_TIME_ZONE = 'Asia/Tokyo';

/** その瞬間の暦日 */
export const dateIn = (at: Date | number, timeZone = BILLING_TIME_ZONE) =>
  toServiceTime(new Date(at), timeZone, 24).serviceDate;
/** その日の始まり */
export const startOfDay = (date: string, timeZone = BILLING_TIME_ZONE) =>
  toInstant(date, 0, timeZone);
export const billingToday = () => dateIn(Date.now());

export const previousPeriod = (period: BillingPeriod): BillingPeriod =>
  billingPeriodOf(addDays(period.start, -1));
export const nextPeriod = (period: BillingPeriod): BillingPeriod =>
  billingPeriodOf(period.end);
export const daysSince = (from: string, to: string): number =>
  Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
