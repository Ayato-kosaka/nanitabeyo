import { Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  checkCouponUseInput,
  couponActiveInput,
  type CouponList,
  type CouponUses,
  couponUsesInput,
  type CouponView,
  createCouponInput,
  type ReservationCoupon,
  updateCouponInput,
} from '@shared/contracts/coupons';
import type { z } from 'zod';
import {
  type ActorContext,
  CurrentActor,
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { CouponUsesService } from './coupon-uses.service';
import { CouponsService } from './coupons.service';

/** #2197 店舗のクーポン。作る・直す・止めるは店長から。使われたかの確かめは、予約を扱う人ならだれでもできる */
@Controller('v1/business/stores/:storeId')
export class CouponsController {
  constructor(
    private readonly coupons: CouponsService,
    private readonly uses: CouponUsesService,
  ) {}

  @Get('coupons')
  @RequireBusinessPermission('reservation:read')
  list(@CurrentStore() store: StoreContext): Promise<CouponList> {
    return this.coupons.list(store);
  }

  @Post('coupons')
  @RequireBusinessPermission('coupon:write')
  create(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(createCouponInput) input: z.output<typeof createCouponInput>,
  ): Promise<CouponView> {
    return this.coupons.create(store, input, actor);
  }

  @Put('coupons/:id')
  @RequireBusinessPermission('coupon:write')
  update(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
    @ZodBody(updateCouponInput) input: z.output<typeof updateCouponInput>,
  ): Promise<CouponView> {
    return this.coupons.update(store, id, input);
  }

  @Put('coupons/:id/active')
  @RequireBusinessPermission('coupon:write')
  setActive(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
    @ZodBody(couponActiveInput) input: z.output<typeof couponActiveInput>,
  ): Promise<CouponView> {
    return this.coupons.setActive(store, id, input.isActive);
  }

  @Get('coupon-uses')
  @RequireBusinessPermission('reservation:read')
  listUses(
    @CurrentStore() store: StoreContext,
    @ZodQuery(couponUsesInput) input: z.output<typeof couponUsesInput>,
  ): Promise<CouponUses> {
    return this.uses.list(store, input);
  }

  @Post('coupon-uses/:id/check')
  @HttpCode(204)
  @RequireBusinessPermission('reservation:write')
  check(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @IdParam('id') id: string,
    @ZodBody(checkCouponUseInput) input: z.output<typeof checkCouponUseInput>,
  ): Promise<void> {
    return this.uses.check(store, id, input.isUsed, actor);
  }

  @Get('reservations/:reservationId/coupon')
  @RequireBusinessPermission('reservation:read')
  ofReservation(
    @CurrentStore() store: StoreContext,
    @IdParam('reservationId') reservationId: string,
  ): Promise<ReservationCoupon> {
    return this.uses.ofReservation(store.storeId, reservationId);
  }
}
