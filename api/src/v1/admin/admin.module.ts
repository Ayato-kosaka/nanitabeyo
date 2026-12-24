import { Module } from '@nestjs/common';
import { BillingModule } from '../business/billing/billing.module';
import { CompanyModule } from '../business/company/company.module';
import { IdentityModule } from '../business/identity/identity.module';
import { LeadsModule } from '../business/leads/leads.module';
import { StoresModule } from '../business/stores/stores.module';
import { SupportModule } from '../business/support/support.module';
import { BillingAdminController } from './billing/billing-admin.controller';
import { LeadsAdminController } from './leads/leads-admin.controller';
import { StoreReviewsController } from './stores/store-reviews.controller';
import { StoreReviewsService } from './stores/store-reviews.service';
import { SupportAdminController } from './support/support-admin.controller';
import { SupportOrganizationsService } from './support/support-organizations.service';

/** #2194 運営の API（/v1/admin） */
@Module({
  imports: [
    StoresModule,
    LeadsModule,
    BillingModule,
    IdentityModule,
    CompanyModule,
    SupportModule,
  ],
  controllers: [
    StoreReviewsController,
    LeadsAdminController,
    BillingAdminController,
    SupportAdminController,
  ],
  providers: [StoreReviewsService, SupportOrganizationsService],
})
export class AdminModule {}
