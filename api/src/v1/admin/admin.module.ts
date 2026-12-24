import { Module } from '@nestjs/common';
import { StoresModule } from '../business/stores/stores.module';
import { StoreReviewsController } from './stores/store-reviews.controller';
import { StoreReviewsService } from './stores/store-reviews.service';

/** #2194 運営の API（/v1/admin） */
@Module({
  imports: [StoresModule],
  controllers: [StoreReviewsController],
  providers: [StoreReviewsService],
})
export class AdminModule {}
