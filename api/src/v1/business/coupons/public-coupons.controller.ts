import { Controller, Get, Param } from '@nestjs/common';
import {
  type CouponRestaurants,
  couponRestaurantsInput,
  type PublicCouponList,
  type ReservationCoupon,
} from '@shared/contracts/coupons';
import type { z } from 'zod';
import { ThrottleGuest, ZodQuery } from '../../../core/business';
import { ManageToken, StoreKey } from '../../guest-booking/guest-params';
import { PublicCouponsService } from './public-coupons.service';

/** #2197 客に見せるクーポン。ログインを求めない */
@Controller('v1')
export class PublicCouponsController {
  constructor(private readonly coupons: PublicCouponsService) {}

  @Get('restaurants/:key/coupons')
  @ThrottleGuest()
  ofStore(@StoreKey() key: string): Promise<PublicCouponList> {
    return this.coupons.ofStore(key);
  }

  @Get('coupons/restaurants')
  @ThrottleGuest()
  restaurants(
    @ZodQuery(couponRestaurantsInput)
    { ids }: z.output<typeof couponRestaurantsInput>,
  ): Promise<CouponRestaurants> {
    return this.coupons.restaurants(ids);
  }

  @Get('booking/:token/coupon')
  @ThrottleGuest()
  ofBooking(@ManageToken() token: string): Promise<ReservationCoupon> {
    return this.coupons.ofBooking(token);
  }
}
