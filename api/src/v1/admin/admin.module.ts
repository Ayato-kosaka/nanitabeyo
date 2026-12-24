import { Module } from '@nestjs/common';
import { LeadsModule } from '../business/leads/leads.module';
import { StoresModule } from '../business/stores/stores.module';
import { LeadsAdminController } from './leads/leads-admin.controller';
import { StoreReviewsController } from './stores/store-reviews.controller';
import { StoreReviewsService } from './stores/store-reviews.service';

/** #2194 運営の API（/v1/admin） */
@Module({
  imports: [StoresModule, LeadsModule],
  controllers: [StoreReviewsController, LeadsAdminController],
  providers: [StoreReviewsService],
})
export class AdminModule {}
