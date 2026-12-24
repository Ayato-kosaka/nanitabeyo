import { createHash } from 'node:crypto';
import type { Prisma } from '../../../../../../shared/prisma/client';
import type { BusinessTransaction } from '../../../../core/business';
import { TEST_CARD_RULES } from '../../payments/gateway/fake.gateway';
import { GatewayRejectedError } from '../../payments/gateway/payment-gateway';
import type { TestCard } from '@shared/contracts/payments';
import {
  type BillingGateway,
  type BillingMockControls,
  type CardSetup,
  InvoiceTotalMismatch,
  type InvoiceState,
} from './billing-gateway';

type FakeCustomer = {
  type: 'billing_customer';
  name: string;
  email: string | null;
  card: TestCard | null;
};
type FakeSetup = CardSetup & {
  type: 'billing_setup';
  testCard: TestCard | null;
};
type FakeInvoice = InvoiceState & {
  type: 'billing_invoice';
  customerId: string;
  doneKeys: string[];
};
type FakeObject = FakeCustomer | FakeSetup | FakeInvoice;

/** #2197 お試しの請求の相手。お金は動かない。姿は FakeGateway と同じく `payments.provider_events` に置く */
export class FakeBillingGateway implements BillingGateway, BillingMockControls {
  readonly provider = 'mock';
  readonly publishableKey = null;

  constructor(private readonly transaction: BusinessTransaction) {}

  createCustomer: BillingGateway['createCustomer'] = async (input) => {
    const id = idFrom('cus', input.organizationId);
    if (!(await this.read<FakeCustomer>(id))) {
      const { name, email } = input;
      await this.write(id, {
        type: 'billing_customer',
        name,
        email,
        card: null,
      });
    }
    return id;
  };

  updateCustomer: BillingGateway['updateCustomer'] = (id, input) =>
    this.change<FakeCustomer>(id, () => input).then(() => undefined);

  createCardSetup: BillingGateway['createCardSetup'] = async (input) => {
    const id = idFrom('seti', input.idempotencyKey);
    const setup: FakeSetup = {
      type: 'billing_setup',
      id,
      customerId: input.customerId,
      isSaved: false,
      clientSecret: `${id}_secret_mock`,
      paymentMethodId: null,
      card: null,
      failureCode: null,
      testCard: null,
    };
    await this.write(id, setup);
    return viewSetup(setup);
  };

  readCardSetup: BillingGateway['readCardSetup'] = async (id) =>
    viewSetup(await this.must<FakeSetup>(id, 'billing_setup'));

  enterSetupCard: BillingMockControls['enterSetupCard'] = async (
    id,
    testCard,
    isRefused,
  ) => {
    await this.must<FakeSetup>(id, 'billing_setup');
    const rule = TEST_CARD_RULES[testCard];
    const failureCode =
      rule.declinesOnEntry ??
      (rule.needsAuthentication && isRefused
        ? 'setup_intent_authentication_failure'
        : null);
    return viewSetup(
      await this.change<FakeSetup>(id, () => ({
        isSaved: failureCode === null,
        failureCode,
        testCard,
        card: { brand: rule.brand, last4: rule.last4 },
        paymentMethodId:
          failureCode === null ? idFrom('pm', `${id}:${testCard}`) : null,
      })),
    );
  };

  setDefaultCard: BillingGateway['setDefaultCard'] = async (
    customerId,
    paymentMethodId,
  ) => {
    const rows = await this.transaction.db.$queryRaw<{ card: TestCard }[]>`
      SELECT payload ->> 'testCard' AS card FROM payments.provider_events
      WHERE type = 'mock.object' AND payload ->> 'type' = 'billing_setup'
        AND payload ->> 'paymentMethodId' = ${paymentMethodId} LIMIT 1`;
    if (!rows[0]) throw new GatewayRejectedError('resource_missing');
    await this.change<FakeCustomer>(customerId, () => ({ card: rows[0].card }));
  };

  issueInvoice: BillingGateway['issueInvoice'] = async (input) => {
    const id = idFrom('in', input.invoiceId);
    const existing = await this.read<FakeInvoice>(id);
    if (existing) return viewInvoice(existing);
    const totalMinor = input.lines.reduce(
      (sum, line) => sum + line.amountMinor + line.taxMinor,
      0,
    );
    if (totalMinor !== input.totalMinor) {
      throw new InvoiceTotalMismatch(input.totalMinor, totalMinor);
    }
    const customer = await this.must<FakeCustomer>(
      input.customerId,
      'billing_customer',
    );
    const invoice: FakeInvoice = {
      type: 'billing_invoice',
      id,
      invoiceId: input.invoiceId,
      customerId: input.customerId,
      status: 'open',
      totalMinor,
      number: `TEST-${id.slice(-8).toUpperCase()}`,
      issuer: input.issuer,
      billingName: customer.name,
      pdfUrl: null,
      paidMs: null,
      attempts: 0,
      failureCode: null,
      doneKeys: [],
    };
    await this.write(id, invoice);
    return viewInvoice(invoice);
  };

  retrieveInvoice: BillingGateway['retrieveInvoice'] = async (id) =>
    viewInvoice(await this.must<FakeInvoice>(id, 'billing_invoice'));

  payInvoice: BillingGateway['payInvoice'] = async (id, key) => {
    const { customerId } = await this.must<FakeInvoice>(id, 'billing_invoice');
    const customer = await this.must<FakeCustomer>(
      customerId,
      'billing_customer',
    );
    return viewInvoice(
      await this.change<FakeInvoice>(id, (invoice) => {
        if (invoice.status !== 'open' || invoice.doneKeys.includes(key)) {
          return {};
        }
        if (!customer.card) return { failureCode: 'no_card' };
        const attempts = invoice.attempts + 1;
        const declined = TEST_CARD_RULES[customer.card].declinesLater ?? null;
        // 残高不足のカードは、2 回目の引き落としから通る
        const isPaid =
          !declined || (declined === 'insufficient_funds' && attempts > 1);
        return {
          attempts,
          doneKeys: [...invoice.doneKeys, key],
          status: isPaid ? 'paid' : 'open',
          paidMs: isPaid ? Date.now() : null,
          failureCode: isPaid ? null : declined,
        };
      }),
    );
  };

  /** 試験で «決済会社の側だけが進んだ» を作る */
  async setInvoice(id: string, change: Partial<InvoiceState>): Promise<void> {
    await this.change<FakeInvoice>(id, () => change);
  }

  private async must<T extends FakeObject>(
    id: string,
    type: T['type'],
  ): Promise<T> {
    const row = await this.read<T>(id);
    if (row?.type !== type) throw new GatewayRejectedError('resource_missing');
    return row;
  }

  /** 同じ請求書を 2 つの操作が同時に払おうとしても、1 回だけ進める */
  private change<T extends FakeObject>(
    id: string,
    work: (row: T) => Partial<T>,
  ): Promise<T> {
    return this.transaction.run(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM payments.provider_events WHERE id = ${rowId(id)} FOR UPDATE`;
      const row = await this.read<T>(id, tx);
      if (!row) throw new GatewayRejectedError('resource_missing');
      const next = { ...row, ...work(row) };
      await this.write(id, next, tx);
      return next;
    });
  }

  private async read<T extends FakeObject>(
    id: string,
    tx: Prisma.TransactionClient = this.transaction.db,
  ): Promise<T | null> {
    const row = await tx.provider_events.findUnique({
      where: { id: rowId(id) },
      select: { payload: true },
    });
    return (row?.payload as unknown as T) ?? null;
  }

  private async write(
    id: string,
    object: FakeObject,
    tx: Prisma.TransactionClient = this.transaction.db,
  ): Promise<void> {
    const payload = object as unknown as Prisma.InputJsonObject;
    await tx.provider_events.upsert({
      where: { id: rowId(id) },
      create: {
        id: rowId(id),
        provider: 'mock',
        type: 'mock.object',
        payload,
        processed_at: new Date(),
      },
      update: { payload },
      select: { id: true },
    });
  }
}

const rowId = (id: string) => `mock:${id}`;
const idFrom = (prefix: string, key: string) =>
  `${prefix}_mock_${createHash('sha256').update(`billing:${key}`).digest('hex').slice(0, 24)}`;

function viewSetup({ type: _type, testCard: _card, ...setup }: FakeSetup) {
  return setup satisfies CardSetup;
}
function viewInvoice({
  type: _type,
  customerId: _customerId,
  doneKeys: _doneKeys,
  ...invoice
}: FakeInvoice) {
  return invoice satisfies InvoiceState;
}
