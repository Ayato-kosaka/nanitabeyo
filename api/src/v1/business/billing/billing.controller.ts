import { Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  type BillingCardSession,
  type BillingContactInput,
  billingContactInput,
  type BillingOverview,
  type BillingVisitList,
  billingVisitsInput,
  cardSetupInput,
  type CardSetupResult,
  cardSetupTestInput,
  type InvoiceDetail,
  type InvoiceList,
  invoiceListInput,
} from '@shared/contracts/billing';
import type { z } from 'zod';
import {
  CurrentOrganization,
  IdParam,
  type OrganizationContext,
  RequireBusinessPermission,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { BillingCustomers } from './billing-customers.service';
import { BillingOverviews } from './billing-overview.service';
import { InvoiceRuns } from './invoice-runs.service';

/** #2197 会社の «契約と請求»（当社への利用料）。客の支払いの受取は payment-account */
@Controller('v1/business/organizations/:organizationId/billing')
export class BillingController {
  constructor(
    private readonly overviews: BillingOverviews,
    private readonly customers: BillingCustomers,
    private readonly invoices: InvoiceRuns,
  ) {}

  @Get()
  @RequireBusinessPermission('billing:read')
  read(
    @CurrentOrganization() { organizationId }: OrganizationContext,
  ): Promise<BillingOverview> {
    return this.overviews.read(organizationId);
  }

  @Get('invoices')
  @RequireBusinessPermission('billing:read')
  listInvoices(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @ZodQuery(invoiceListInput) input: z.output<typeof invoiceListInput>,
  ): Promise<InvoiceList> {
    return this.overviews.listInvoices(organizationId, input);
  }

  @Get('invoices/:invoiceId')
  @RequireBusinessPermission('billing:read')
  readInvoice(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @IdParam('invoiceId') invoiceId: string,
  ): Promise<InvoiceDetail> {
    return this.overviews.readInvoice(organizationId, invoiceId);
  }

  @Get('visits/:contractStoreId')
  @RequireBusinessPermission('billing:read')
  listVisits(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @IdParam('contractStoreId') storeId: string,
    @ZodQuery(billingVisitsInput) input: z.output<typeof billingVisitsInput>,
  ): Promise<BillingVisitList> {
    return this.overviews.listVisits(organizationId, storeId, input.month);
  }

  @Put('contact')
  @RequireBusinessPermission('billing:write')
  async setContact(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @ZodBody(billingContactInput) input: BillingContactInput,
  ): Promise<BillingOverview> {
    await this.customers.setContact(organizationId, input);
    return this.overviews.read(organizationId);
  }

  @Post('card-setup')
  @HttpCode(200)
  @RequireBusinessPermission('billing:write')
  startCard(
    @CurrentOrganization() { organizationId }: OrganizationContext,
  ): Promise<BillingCardSession> {
    return this.customers.startCard(organizationId);
  }

  /** お試しのときだけ。本物では 404 */
  @Post('card-setup/test-card')
  @HttpCode(200)
  @RequireBusinessPermission('billing:write')
  async enterTestCard(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @ZodBody(cardSetupTestInput) input: z.output<typeof cardSetupTestInput>,
  ): Promise<CardSetupResult> {
    const { setupId, card, isAuthenticationRefused } = input;
    return this.afterCard(
      organizationId,
      await this.customers.enterTestCard(
        organizationId,
        setupId,
        card,
        isAuthenticationRefused,
      ),
    );
  }

  @Post('card-setup/finish')
  @HttpCode(200)
  @RequireBusinessPermission('billing:write')
  async finishCard(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @ZodBody(cardSetupInput) { setupId }: z.output<typeof cardSetupInput>,
  ): Promise<CardSetupResult> {
    return this.afterCard(
      organizationId,
      await this.customers.finishCard(organizationId, setupId),
    );
  }

  @Post('invoices/:invoiceId/pay')
  @HttpCode(200)
  @RequireBusinessPermission('billing:write')
  async pay(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @IdParam('invoiceId') invoiceId: string,
  ): Promise<BillingOverview> {
    await this.invoices.payNow(organizationId, invoiceId);
    return this.overviews.read(organizationId);
  }

  /** カードを替えたら、断られて止まっている請求をすぐに払う。店舗に 2 度操作させない */
  private async afterCard(
    organizationId: string,
    result: CardSetupResult,
  ): Promise<CardSetupResult> {
    if (result.isSaved) await this.invoices.payAll(organizationId);
    return result;
  }
}
