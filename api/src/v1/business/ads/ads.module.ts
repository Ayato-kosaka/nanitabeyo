import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../core/ledger';
import { StorageModule } from '../../../core/storage/storage.module';
import { NotificationsModule } from '../../notifications/notifications.module';
import { AdsClock } from './ads-clock.service';
import { AdsMoney } from './ads-money';
import { AdsReviewService } from './ads-review.service';
import { CampaignsController } from './campaigns.controller';
import { CampaignsService } from './campaigns.service';
import { CreatorsController } from './creators.controller';
import { CreatorsService } from './creators.service';
import { PayoutsService } from './payouts.service';
import { RewardNoticesService } from './reward-notices.service';
import { SettlementsService } from './settlements.service';

/** #2197 投稿の募集（店舗・運営・投稿者） */
@Module({
  imports: [LedgerCoreModule, NotificationsModule, StorageModule],
  controllers: [CampaignsController, CreatorsController],
  providers: [
    AdsClock,
    AdsMoney,
    AdsReviewService,
    CampaignsService,
    CreatorsService,
    PayoutsService,
    RewardNoticesService,
    SettlementsService,
  ],
  exports: [AdsClock, AdsReviewService, PayoutsService],
})
export class AdsModule {}
