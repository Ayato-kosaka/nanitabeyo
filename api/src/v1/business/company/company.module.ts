import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../core/ledger';
import { StoresModule } from '../stores/stores.module';
import { SupportModule } from '../support/support.module';
import { ClosingService } from './closing.service';
import {
  ClosedOrganizationsController,
  CompanySettingsController,
} from './company-settings.controller';
import { DataExportService } from './data-export.service';
import { OrganizationProfileService } from './organization-profile.service';
import { SsoService } from './sso.service';
import { StoreCopyService } from './store-copy.service';

/** #2194 会社の情報・店舗のコピー・書き出し・解約・SSO */
@Module({
  imports: [LedgerCoreModule, StoresModule, SupportModule],
  controllers: [CompanySettingsController, ClosedOrganizationsController],
  providers: [
    ClosingService,
    DataExportService,
    OrganizationProfileService,
    SsoService,
    StoreCopyService,
  ],
  exports: [ClosingService, SsoService],
})
export class CompanyModule {}
