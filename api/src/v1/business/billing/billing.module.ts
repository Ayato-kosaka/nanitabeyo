import { Module, type OnModuleInit } from '@nestjs/common';
import { BusinessCoreModule } from '../../../core/business/business-core.module';
import { LoggerModule } from '../../../core/logger/logger.module';
import { PaymentsModule } from '../payments/payments.module';
import { ProviderEvents } from '../payments/provider-events.service';
import { StoresModule } from '../stores/stores.module';
import { BillingAdminService } from './billing-admin.service';
import { BillingController } from './billing.controller';
import { BillingCustomers } from './billing-customers.service';
import { BillingJobs } from './billing-jobs.service';
import { BillingOverviews } from './billing-overview.service';
import { BillingStore } from './billing.store';
import { Eligibility } from './eligibility.service';
import { BillingGateways } from './gateway/billing-gateways';
import { InvoiceDrafts } from './invoice-drafts.service';
import { InvoiceRuns } from './invoice-runs.service';
import { VisitCredits } from './visit-credits.service';

/** #2197 店舗 → 当社の利用料（契約・割引の条件・来店の還元・請求書） */
@Module({
  imports: [BusinessCoreModule, LoggerModule, PaymentsModule, StoresModule],
  controllers: [BillingController],
  providers: [
    BillingAdminService,
    BillingCustomers,
    BillingGateways,
    BillingJobs,
    BillingOverviews,
    BillingStore,
    Eligibility,
    InvoiceDrafts,
    InvoiceRuns,
    VisitCredits,
  ],
  exports: [BillingAdminService, BillingJobs],
})
export class BillingModule implements OnModuleInit {
  constructor(
    private readonly events: ProviderEvents,
    private readonly invoices: InvoiceRuns,
  ) {}

  onModuleInit(): void {
    this.events.handleInvoice((id) => this.invoices.syncByProviderId(id));
  }
}
