import { Module, type OnModuleInit } from '@nestjs/common';
import { LedgerCoreModule, OutboxRegistry } from '../../../core/ledger';
import { CouponUsesService } from './coupon-uses.service';
import { CouponsController } from './coupons.controller';
import { CouponsService } from './coupons.service';

/** #2197 店舗のクーポン */
@Module({
  imports: [LedgerCoreModule],
  controllers: [CouponsController],
  providers: [CouponsService, CouponUsesService],
  exports: [CouponUsesService],
})
export class CouponsModule implements OnModuleInit {
  constructor(
    private readonly outbox: OutboxRegistry,
    private readonly uses: CouponUsesService,
  ) {}

  onModuleInit(): void {
    this.outbox.plan(this.uses.follow);
  }
}
