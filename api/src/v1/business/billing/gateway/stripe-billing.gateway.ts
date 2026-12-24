import Stripe = require('stripe');
import {
  cardOf,
  guard,
  idOf,
  type StripeServer,
  stripeClient,
} from '../../payments/gateway/stripe.gateway';
import {
  type BillingGateway,
  type CardSetup,
  type InvoiceIssuer,
  type InvoiceState,
  InvoiceTotalMismatch,
  type IssueInvoice,
} from './billing-gateway';

/** 1 回の呼び出しで足せる明細の数 */
const LINES_PER_CALL = 100;
const EXPAND_INVOICE = [
  'account_tax_ids',
  'payments.data.payment.payment_intent',
];
/** 相手の請求書に付ける、こちらの番号 */
const INVOICE_TAG = 'nanitabeyo_invoice_id';

/**
 * #2197 Stripe の請求書。店の口座ではなく、当社の口座で使う（`stripeAccount` を付けない）。
 *
 * 【設計】
 * - Stripe の自動計算（定期課金・税・割引）を使わず、確定した明細と税額をそのまま載せる。
 *   税の端数処理が当社の計算と 1 円ずれることを避けるため、税額は行ごとに指定する。
 * - 自動で進む設定（auto_advance）を切る。引き落としとやり直しの時期は当社が決める。
 */
export class StripeBillingGateway implements BillingGateway {
  readonly provider = 'stripe';
  private readonly stripe: InstanceType<typeof Stripe>;

  constructor(
    secretKey: string,
    readonly publishableKey: string | null,
    server?: StripeServer,
  ) {
    this.stripe = stripeClient(secretKey, server);
  }

  createCustomer: BillingGateway['createCustomer'] = (input) =>
    guard(async () => {
      const customer = await this.stripe.customers.create(
        {
          name: input.name,
          ...(input.email ? { email: input.email } : {}),
          preferred_locales: ['ja'],
          metadata: { organization_id: input.organizationId },
        },
        { idempotencyKey: `billing-customer:${input.organizationId}` },
      );
      return customer.id;
    });

  updateCustomer: BillingGateway['updateCustomer'] = (id, input) =>
    guard(async () => {
      await this.stripe.customers.update(id, {
        name: input.name,
        email: input.email ?? '',
      });
    });

  createCardSetup: BillingGateway['createCardSetup'] = (input) =>
    guard(async () =>
      readSetup(
        await this.stripe.setupIntents.create(
          {
            customer: input.customerId,
            usage: 'off_session',
            allowed_payment_method_types: ['card'],
            payment_method_options: { card: { request_three_d_secure: 'any' } },
            expand: ['payment_method'],
          },
          { idempotencyKey: input.idempotencyKey },
        ),
      ),
    );

  readCardSetup: BillingGateway['readCardSetup'] = (id) =>
    guard(async () =>
      readSetup(
        await this.stripe.setupIntents.retrieve(id, {
          expand: ['payment_method'],
        }),
      ),
    );

  setDefaultCard: BillingGateway['setDefaultCard'] = (id, paymentMethodId) =>
    guard(async () => {
      await this.stripe.customers.update(id, {
        invoice_settings: { default_payment_method: paymentMethodId },
      });
    });

  issueInvoice: BillingGateway['issueInvoice'] = (input) =>
    guard(async () => {
      const invoice =
        (await this.findIssued(input)) ?? (await this.createDraft(input));
      if (invoice.status !== 'draft') return readInvoice(invoice);
      // 明細を足している途中で落ちた請求書は、残りだけを足す
      const { length: have } = await this.stripe.invoices
        .listLineItems(invoice.id, { limit: LINES_PER_CALL })
        .autoPagingToArray({ limit: 10_000 });
      for (let from = have; from < input.lines.length; from += LINES_PER_CALL) {
        await this.stripe.invoices.addLines(
          invoice.id,
          {
            lines: input.lines
              .slice(from, from + LINES_PER_CALL)
              .map((line) => ({
                description: line.name,
                amount: line.amountMinor,
                discountable: false,
                tax_amounts: [
                  {
                    amount: line.taxMinor,
                    taxable_amount: line.amountMinor,
                    tax_rate_data: {
                      display_name: '消費税',
                      country: 'JP',
                      inclusive: false,
                      percentage: line.taxRateBp / 100,
                    },
                  },
                ],
              })),
          },
          { idempotencyKey: `invoice:${input.invoiceId}:lines:${from}` },
        );
      }
      const filled = await this.stripe.invoices.retrieve(invoice.id);
      if (filled.total !== input.totalMinor) {
        throw new InvoiceTotalMismatch(input.totalMinor, filled.total);
      }
      return readInvoice(
        await this.stripe.invoices.finalizeInvoice(
          invoice.id,
          { auto_advance: false, expand: EXPAND_INVOICE },
          { idempotencyKey: `invoice:${input.invoiceId}:finalize` },
        ),
      );
    });

  retrieveInvoice: BillingGateway['retrieveInvoice'] = (id) =>
    guard(async () =>
      readInvoice(
        await this.stripe.invoices.retrieve(id, { expand: EXPAND_INVOICE }),
      ),
    );

  payInvoice: BillingGateway['payInvoice'] = (id, idempotencyKey) =>
    guard(async () => {
      try {
        await this.stripe.invoices.pay(
          id,
          { off_session: true },
          { idempotencyKey },
        );
      } catch (error) {
        // 断られた・カードが無い・もう支払い済み。どれも «いまの姿» を見て決める
        const isAnswer =
          error instanceof Stripe.errors.StripeCardError ||
          error instanceof Stripe.errors.StripeInvalidRequestError;
        if (!isAnswer) throw error;
        const state = await this.retrieveInvoice(id);
        return state.status === 'paid'
          ? state
          : {
              ...state,
              failureCode:
                state.failureCode ??
                error.decline_code ??
                error.code ??
                'unknown',
            };
      }
      return this.retrieveInvoice(id);
    });

  private async createDraft(input: IssueInvoice): Promise<Stripe.Invoice> {
    const taxId = await this.taxIdOf(input.issuer);
    const { name, address } = input.issuer;
    return this.stripe.invoices.create(
      {
        customer: input.customerId,
        currency: input.currency.toLowerCase(),
        collection_method: 'charge_automatically',
        auto_advance: false,
        pending_invoice_items_behavior: 'exclude',
        description: input.note,
        footer: [name, address].filter(Boolean).join('\n'),
        ...(taxId ? { account_tax_ids: [taxId] } : {}),
        metadata: { [INVOICE_TAG]: input.invoiceId },
      },
      { idempotencyKey: `invoice:${input.invoiceId}` },
    );
  }

  /** 冪等の鍵は 24 時間で消える。翌日のやり直しで 2 枚目を作らないよう、番号でも探す */
  private async findIssued(
    input: IssueInvoice,
  ): Promise<Stripe.Invoice | null> {
    const { data } = await this.stripe.invoices.list({
      customer: input.customerId,
      limit: 100,
      expand: EXPAND_INVOICE.map((path) => `data.${path}`).slice(0, 1),
    });
    return (
      data.find(
        (invoice) =>
          invoice.metadata?.[INVOICE_TAG] === input.invoiceId &&
          invoice.status !== 'void',
      ) ?? null
    );
  }

  private async taxIdOf({
    registrationNumber,
  }: InvoiceIssuer): Promise<string | null> {
    if (!registrationNumber) return null;
    const owner = { type: 'self' as const };
    const { data } = await this.stripe.taxIds.list({ owner, limit: 100 });
    const found = data.find((taxId) => taxId.value === registrationNumber);
    if (found) return found.id;
    const created = await this.stripe.taxIds.create({
      type: 'jp_trn',
      value: registrationNumber,
      owner,
    });
    return created.id;
  }
}

function readSetup(intent: Stripe.SetupIntent): CardSetup {
  const error = intent.last_setup_error;
  return {
    id: intent.id,
    customerId: idOf(intent.customer),
    isSaved: intent.status === 'succeeded',
    clientSecret: intent.client_secret,
    paymentMethodId: idOf(intent.payment_method),
    card: cardOf(intent.payment_method),
    failureCode: error?.decline_code ?? error?.code ?? null,
  };
}

function readInvoice(invoice: Stripe.Invoice): InvoiceState {
  const [name, ...address] = (invoice.footer ?? '').split('\n');
  const taxIds = (invoice.account_tax_ids ?? []).flatMap((taxId) =>
    typeof taxId === 'object' && 'value' in taxId ? [taxId.value] : [],
  );
  const intent = invoice.payments?.data
    .map((entry) => entry.payment.payment_intent)
    .findLast((entry) => typeof entry === 'object');
  const error = typeof intent === 'object' ? intent.last_payment_error : null;
  const paidAt = invoice.status_transitions?.paid_at ?? null;
  return {
    id: invoice.id,
    invoiceId: invoice.metadata?.[INVOICE_TAG] ?? null,
    status: (invoice.status ?? 'draft') as InvoiceState['status'],
    totalMinor: invoice.total,
    number: invoice.number,
    issuer: {
      name: name || (invoice.account_name ?? ''),
      address: address.join('\n') || null,
      registrationNumber: taxIds[0] ?? null,
    },
    billingName: invoice.customer_name,
    pdfUrl: invoice.invoice_pdf ?? null,
    paidMs: paidAt === null ? null : paidAt * 1000,
    attempts: invoice.attempt_count,
    failureCode: error
      ? error.code === 'authentication_required'
        ? error.code
        : (error.decline_code ?? error.code ?? 'unknown')
      : null,
  };
}
