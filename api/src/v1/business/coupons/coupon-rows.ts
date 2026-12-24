import type { AttachedCoupon, PublicCoupon } from '@shared/contracts/coupons';
import type { Coupon, CouponUseState } from '@shared/domain/coupon';
import type {
  coupon_redemptions,
  coupons,
} from '../../../../../shared/prisma/client';

export const toDate = (date: string): Date => new Date(`${date}T00:00:00Z`);
export const toText = (date: Date): string => date.toISOString().slice(0, 10);

const numberOf = (value: bigint | null) =>
  value === null ? null : Number(value);

/** 規則（shared/domain/coupon.ts）に渡す形 */
export const toCoupon = (row: coupons): Coupon => ({
  title: row.title,
  benefitKind: row.benefit_kind as Coupon['benefitKind'],
  benefitMinor: numberOf(row.benefit_minor),
  percentBp: row.percent_bp,
  currency: row.currency,
  minSpendMinor: Number(row.min_spend_minor),
  perPartyLimit: row.per_party_limit,
  audience: row.audience as Coupon['audience'],
  validFrom: toText(row.valid_from),
  validUntil: toText(row.valid_until),
  isActive: row.is_active,
});

/** 店舗にも客にも見せてよい部分 */
export const toPublicCoupon = (row: coupons): PublicCoupon => {
  const { isActive: _isActive, ...coupon } = toCoupon(row);
  return { id: row.id, ...coupon, reuseDays: row.reuse_days };
};

type UseRow = Pick<coupon_redemptions, 'status' | 'reject_reason'>;
export function useStateOf({ status, reject_reason }: UseRow): CouponUseState {
  if (status === 'settled' || status === 'credited') return 'used';
  if (status === 'rejected') return 'not_used';
  if (status === 'released') return 'released';
  return reject_reason === null ? 'reserved' : 'check';
}
/** useStateOf の逆向き */
export const useColumns = (
  state: CouponUseState,
  isSeated: boolean,
): string => {
  switch (state) {
    case 'reserved':
      return isSeated ? 'visited' : 'reserved';
    case 'check':
      return 'visited';
    case 'used':
      return 'settled';
    case 'not_used':
      return 'rejected';
    case 'released':
      return 'released';
  }
};

export const toAttached = (
  row: coupon_redemptions & { coupons: coupons },
): AttachedCoupon => ({
  ...toPublicCoupon(row.coupons),
  state: useStateOf(row),
  reason: row.reject_reason as AttachedCoupon['reason'],
  useId: row.id,
});
