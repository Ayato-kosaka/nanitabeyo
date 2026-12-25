import { Injectable } from '@nestjs/common';
import type {
  CouponRestaurants,
  PublicCouponList,
  ReservationCoupon,
} from '@shared/contracts/coupons';
import { toServiceTime } from '@shared/domain/serviceDate';
import { BusinessTransaction } from '../../../core/business';
import {
  GuestAvailability,
  receptionOf,
} from '../../guest-booking/guest-availability';
import { openByToken } from '../../guest-booking/guest-reservation-view';
import { GuestStores } from '../../guest-booking/guest-stores';
import { hasBusinessStores } from '../../restaurants/managed-store';
import { toDate, toPublicCoupon } from './coupon-rows';
import { CouponUsesService } from './coupon-uses.service';

/**
 * #2197 客に見せるクーポン。店のページ・予約の画面・料理を選んだあとの店の一覧だけが読む。
 * 検索と並び順の API からは読まない（クーポンの有無で順番を変えない）。
 */
@Injectable()
export class PublicCouponsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly stores: GuestStores,
    private readonly availability: GuestAvailability,
    private readonly uses: CouponUsesService,
  ) {}

  async ofStore(key: string): Promise<PublicCouponList> {
    const store = await this.stores.find(key);
    if (!store) return { items: [] };
    const settings = await this.availability.settingsOf(store);
    // クーポンは予約のときに選ぶ。予約できない店で見せると、使えないものを見せることになる
    if (receptionOf(store, settings, Date.now()).state !== 'open') {
      return { items: [] };
    }
    const { serviceDate: today } = toServiceTime(
      new Date(),
      store.timeZone,
      settings.dayEndHour,
    );
    const rows = await this.transaction.db.coupons.findMany({
      where: {
        store_id: store.storeId,
        is_active: true,
        valid_until: { gte: toDate(today) },
      },
      orderBy: [{ valid_from: 'asc' }, { created_at: 'desc' }],
      take: 20,
    });
    return { items: rows.map(toPublicCoupon) };
  }

  /** いま使えるクーポンのある店。まだ業務のスキーマが無い DB では空を返す */
  async restaurants(ids: readonly string[]): Promise<CouponRestaurants> {
    const { db } = this.transaction;
    if (ids.length === 0 || !(await hasBusinessStores(db)))
      return { items: [] };
    const items = await db.$queryRaw<CouponRestaurants['items'][number][]>`
      SELECT DISTINCT ON (sto.restaurant_id) sto.restaurant_id AS "restaurantId", cpn.id, cpn.title,
        cpn.benefit_kind AS "benefitKind", cpn.benefit_minor::int AS "benefitMinor", cpn.percent_bp AS "percentBp",
        cpn.currency, cpn.min_spend_minor::int AS "minSpendMinor", cpn.audience
      FROM business.stores sto
      JOIN booking.store_settings cfg ON cfg.store_id = sto.id AND cfg.web_enabled
        AND (cfg.web_paused_until IS NULL OR cfg.web_paused_until <= now())
      JOIN ads.coupons cpn ON cpn.store_id = sto.id AND cpn.is_active
        AND ((now() AT TIME ZONE sto.timezone) - make_interval(hours => cfg.day_end_hour - 24))::date
          BETWEEN cpn.valid_from AND cpn.valid_until
      WHERE sto.restaurant_id = ANY(${[...ids]}::uuid[]) AND sto.verification_status = 'verified' AND sto.status = 'active'
      ORDER BY sto.restaurant_id, cpn.valid_until, cpn.id`;
    return { items };
  }

  async ofBooking(token: string): Promise<ReservationCoupon> {
    const row = await openByToken(this.transaction.db, token);
    return this.uses.ofReservation(row.store_id, row.id);
  }
}
