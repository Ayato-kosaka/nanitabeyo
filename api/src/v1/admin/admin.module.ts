import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../core/ledger';
import { AdsModule } from '../business/ads/ads.module';
import { BillingModule } from '../business/billing/billing.module';
import { CompanyModule } from '../business/company/company.module';
import { ContentModule } from '../business/content/content.module';
import { IdentityModule } from '../business/identity/identity.module';
import { LeadsModule } from '../business/leads/leads.module';
import { StoresModule } from '../business/stores/stores.module';
import { SupportModule } from '../business/support/support.module';
import { AdsAdminController } from './ads/ads-admin.controller';
import { AnnouncementsController } from './announcements/announcements.controller';
import { AnnouncementsService } from './announcements/announcements.service';
import { BillingAdminController } from './billing/billing-admin.controller';
import { ContentsController } from './contents/contents.controller';
import { ContentsService } from './contents/contents.service';
import { LeadsAdminController } from './leads/leads-admin.controller';
import { SharedStoresController } from './shared-stores/shared-stores.controller';
import { SharedStoresService } from './shared-stores/shared-stores.service';
import { StoreReviewsController } from './stores/store-reviews.controller';
import { StoreReviewsService } from './stores/store-reviews.service';
import { SupportAdminController } from './support/support-admin.controller';
import { SupportOrganizationsService } from './support/support-organizations.service';

/** #2194 運営の API（/v1/admin） */
@Module({
  imports: [
    LedgerCoreModule,
    AdsModule,
    StoresModule,
    LeadsModule,
    BillingModule,
    IdentityModule,
    CompanyModule,
    ContentModule,
    SupportModule,
  ],
  controllers: [
    AdsAdminController,
    StoreReviewsController,
    LeadsAdminController,
    BillingAdminController,
    SupportAdminController,
    AnnouncementsController,
    ContentsController,
    SharedStoresController,
  ],
  providers: [
    AnnouncementsService,
    ContentsService,
    SharedStoresService,
    StoreReviewsService,
    SupportOrganizationsService,
  ],
})
export class AdminModule {}
