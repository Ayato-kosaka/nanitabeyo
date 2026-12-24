import { Module } from '@nestjs/common';
import { GuestBookingModule } from '../../guest-booking/guest-booking.module';
import { CouponsModule } from './coupons.module';
import { PublicCouponsController } from './public-coupons.controller';
import { PublicCouponsService } from './public-coupons.service';

/**
 * 客に見せる側だけを分ける。予約の API（GuestBookingModule）がクーポンの記録（CouponsModule）を使うので、
 * 1 つのモジュールにまとめると互いに読み込み合う
 */
@Module({
  imports: [GuestBookingModule, CouponsModule],
  controllers: [PublicCouponsController],
  providers: [PublicCouponsService],
})
export class PublicCouponsModule {}
