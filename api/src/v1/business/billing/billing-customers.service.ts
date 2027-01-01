import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  BillingCardSession,
  BillingContactInput,
  BillingOverview,
  CardSetupResult,
} from '@shared/contracts/billing';
import type { TestCard } from '@shared/contracts/payments';
import {
  AuditService,
  BusinessTransaction,
  notFound,
} from '../../../core/business';
import { askGateway } from '../payments/gateway/ask-gateway';
import {
  GatewayAccountHiddenError,
  GatewayRejectedError,
} from '../payments/gateway/payment-gateway';
import type { BillingGateway, CardSetup } from './gateway/billing-gateway';
import { BillingGateways } from './gateway/billing-gateways';
import { problemOf } from './billing-problem';

/** #2197 当社へ支払う側としての会社（宛名・送付先・カード）。カード番号は受け取らない */
@Injectable()
export class BillingCustomers {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly gateways: BillingGateways,
    private readonly audit: AuditService,
  ) {}

  async read(
    organizationId: string,
  ): Promise<Pick<BillingOverview, 'payment' | 'contact'>> {
    const { row, defaultName } = await this.load(organizationId);
    const gateway = this.gateways.current();
    // お試しで登録したカードを、本物に切り替えた後に «登録済み» と見せない
    const isCurrent = row?.provider === gateway?.provider;
    return {
      payment: {
        method:
          row?.payment_method === 'bank_transfer' ? 'bank_transfer' : 'card',
        brand: isCurrent ? (row?.card_brand ?? null) : null,
        last4: isCurrent ? (row?.card_last4 ?? null) : null,
      },
      contact: {
        name: row?.billing_name ?? null,
        defaultName,
        email: row?.billing_email ?? null,
        ccEmails: row?.billing_cc_emails ?? [],
      },
    };
  }

  async setContact(
    organizationId: string,
    input: BillingContactInput,
  ): Promise<void> {
    const { row, defaultName } = await this.load(organizationId);
    const gateway = this.gateways.current();
    if (row?.provider_customer_id && gateway?.provider === row.provider) {
      const customerId = row.provider_customer_id;
      await askGateway(() =>
        gateway.updateCustomer(customerId, {
          name: input.name ?? defaultName,
          email: input.email,
        }),
      );
    }
    const columns = {
      billing_name: input.name,
      billing_email: input.email,
      billing_cc_emails: [...new Set(input.ccEmails)],
      updated_at: new Date(),
    };
    await this.transaction.run(async (tx) => {
      await tx.billing_customers.upsert({
        where: { organization_id: organizationId },
        create: {
          organization_id: organizationId,
          provider: gateway?.provider ?? 'stripe',
          ...columns,
        },
        update: columns,
        select: { organization_id: true },
      });
      await this.audit.record(tx, {
        organizationId,
        action: 'billing.contact_changed',
        targetType: 'organization',
        targetId: organizationId,
      });
    });
  }

  /** 決済会社の側の顧客。無ければ作る。同じ会社では何度呼んでも 1 つ */
  async ensure(
    organizationId: string,
    gateway: BillingGateway,
  ): Promise<string> {
    const { row, defaultName } = await this.load(organizationId);
    if (row?.provider_customer_id && row.provider === gateway.provider) {
      return row.provider_customer_id;
    }
    const customerId = await gateway.createCustomer({
      organizationId,
      name: row?.billing_name ?? defaultName,
      email: row?.billing_email ?? null,
    });
    const columns = {
      provider: gateway.provider,
      provider_customer_id: customerId,
      card_brand: null,
      card_last4: null,
      updated_at: new Date(),
    };
    await this.transaction.db.billing_customers.upsert({
      where: { organization_id: organizationId },
      create: { organization_id: organizationId, ...columns },
      update: columns,
      select: { organization_id: true },
    });
    return customerId;
  }

  // ---- カード ----

  async startCard(organizationId: string): Promise<BillingCardSession> {
    const gateway = this.gateways.must();
    return askGateway(async () => {
      const customerId = await this.ensure(organizationId, gateway);
      const setup = await gateway.createCardSetup({
        customerId,
        idempotencyKey: `billing-card:${randomUUID()}`,
      });
      return {
        setupId: setup.id,
        clientSecret: setup.clientSecret!,
        publishableKey: gateway.publishableKey,
        isMock: gateway.provider === 'mock',
      };
    });
  }

  async enterTestCard(
    organizationId: string,
    setupId: string,
    card: TestCard,
    isRefused: boolean,
  ): Promise<CardSetupResult> {
    const gateway = this.gateways.must();
    if (gateway.provider !== 'mock') throw notFound('NOT_FOUND');
    await this.mustOwn(organizationId, setupId, gateway);
    await this.gateways.fake.enterSetupCard(setupId, card, isRefused);
    return this.finishCard(organizationId, setupId);
  }

  /** 画面の返事は信じない。決済会社に聞いて、登録できていれば今後の引き落としに使う */
  async finishCard(
    organizationId: string,
    setupId: string,
  ): Promise<CardSetupResult> {
    const gateway = this.gateways.must();
    const setup = await this.mustOwn(organizationId, setupId, gateway);
    if (!setup.isSaved || !setup.paymentMethodId || !setup.card) {
      return {
        isSaved: false,
        problem: problemOf(setup.failureCode) ?? 'try_again',
        card: null,
      };
    }
    const { card, paymentMethodId } = setup;
    await askGateway(() =>
      gateway.setDefaultCard(setup.customerId!, paymentMethodId),
    );
    await this.transaction.run(async (tx) => {
      const { count } = await tx.billing_customers.updateMany({
        where: { organization_id: organizationId },
        data: {
          card_brand: card.brand,
          card_last4: card.last4,
          updated_at: new Date(),
        },
      });
      if (count === 0) throw notFound('NOT_FOUND');
      await this.audit.record(tx, {
        organizationId,
        action: 'billing.card_changed',
        targetType: 'organization',
        targetId: organizationId,
      });
    });
    return { isSaved: true, problem: null, card };
  }

  /** ほかの会社の登録の番号を送られても、動かさない */
  private async mustOwn(
    organizationId: string,
    setupId: string,
    gateway: BillingGateway,
  ): Promise<CardSetup> {
    const { row } = await this.load(organizationId);
    const setup = await askGateway(() =>
      gateway.readCardSetup(setupId).catch((error: unknown) => {
        const isUnknownSetup =
          error instanceof GatewayRejectedError ||
          error instanceof GatewayAccountHiddenError;
        if (isUnknownSetup) return null;
        throw error;
      }),
    );
    if (!setup?.customerId || setup.customerId !== row?.provider_customer_id) {
      throw notFound('NOT_FOUND');
    }
    return setup;
  }

  private async load(organizationId: string) {
    const found = await this.transaction.db.organizations.findUniqueOrThrow({
      where: { id: organizationId },
      select: { name: true, billing_customers: true },
    });
    return { row: found.billing_customers, defaultName: found.name };
  }
}
