import { Injectable } from '@nestjs/common';
import type {
  BillingContract,
  BillingDue,
  BillingEstimate,
  BillingLine,
  BillingOverview,
  BillingRule,
  BillingStore as BillingStoreView,
  BillingStoreLines,
  BillingVisitList,
  BillingVisits,
  InvoiceDetail,
  InvoiceList,
  InvoiceStatus,
  InvoiceSummary,
} from '@shared/contracts/billing';
import {
  type BillingPeriod,
  billingPeriodOf,
  INVOICE_ISSUE_DAY,
  type InvoiceDraft,
  PAYMENT_DUE_DAYS,
  ruleStateOf,
  type StoreBill,
  taxesOf,
} from '@shared/domain/billing';
import { addDays } from '@shared/domain/serviceDate';
import { creditPeriodOf } from '@shared/domain/visitCredit';
import { BusinessTransaction, notFound } from '../../../core/business';
import { decodeCursor, encodeCursor } from '../guests/guest-search';
import { isGatewayError } from '../payments/gateway/ask-gateway';
import { fromDateColumn } from '../stores/store-values';
import {
  BillingStore,
  type Contract,
  planOf,
  STORE_NAME,
  storeNameOf,
} from './billing.store';
import { BillingCustomers } from './billing-customers.service';
import {
  billingToday,
  dateIn,
  nextPeriod,
  previousPeriod,
} from './billing-dates';
import { problemOf } from './billing-problem';
import { Eligibility, type Judgement } from './eligibility.service';
import type { InvoiceState } from './gateway/billing-gateway';
import { BillingGateways } from './gateway/billing-gateways';
import { InvoiceDrafts } from './invoice-drafts.service';
import { InvoiceRuns, issuerNow } from './invoice-runs.service';
import { VisitCredits, type VisitBook } from './visit-credits.service';

type InvoiceRow = NonNullable<Awaited<ReturnType<InvoiceRuns['find']>>>;

/** #2197 «契約と請求» の画面。読むだけ。計算は確定のときと同じ部品を通す */
@Injectable()
export class BillingOverviews {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly store: BillingStore,
    private readonly drafts: InvoiceDrafts,
    private readonly visits: VisitCredits,
    private readonly eligibility: Eligibility,
    private readonly customers: BillingCustomers,
    private readonly invoices: InvoiceRuns,
    private readonly gateways: BillingGateways,
  ) {}

  async read(organizationId: string): Promise<BillingOverview> {
    const { db } = this.transaction;
    const today = billingToday();
    const period = await this.nextBilled(organizationId, today);
    const contracts = (
      await this.store.contracts(db, organizationId, period)
    ).filter((row) => row.isLatest);
    const books = new Map<string, VisitBook>();
    for (const contract of contracts) {
      const book = await this.visits.read(db, contract).catch(() => null);
      if (book) books.set(contract.storeId, book);
    }
    const openPeriod = (await this.store.openPeriod(db, organizationId)) ?? '';
    const pending = new Map(
      [...books].map(([storeId, book]) => [
        storeId,
        pendingOf(book, period, openPeriod),
      ]),
    );
    const { draft, hold } = await this.drafts.build(
      db,
      contracts,
      period,
      // まだ確定していない来店の還元も、見込みには入れる
      (input) => ({
        ...input,
        credits: [
          ...input.credits,
          {
            kind: 'visit_credit',
            amountMinor: pending.get(input.storeId)?.amountMinor ?? 0,
          },
        ],
      }),
    );
    const history = await this.eligibility.history(
      db,
      contracts.map((row) => row.storeId),
      today,
    );
    const stores = await db.stores.findMany({
      where: {
        organization_id: organizationId,
        is_demo: false,
        OR: [
          { status: { not: 'closed' } },
          { id: { in: contracts.map((row) => row.storeId) } },
        ],
      },
      select: { id: true, ...STORE_NAME },
    });
    const billed = await this.customers.read(organizationId);
    const isContracted = contracts.some((row) => row.status !== 'cancelled');
    return {
      currency: draft?.currency ?? 'JPY',
      today,
      isMock: this.gateways.mode === 'fake',
      stores: stores
        .map((row) => ({ id: row.id, name: storeNameOf(row) }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ja'))
        .map((row): BillingStoreView => {
          const contract = contracts.find((entry) => entry.storeId === row.id);
          const bill = draft?.stores.find((entry) => entry.storeId === row.id);
          return {
            storeId: row.id,
            name: row.name,
            contract: contract
              ? this.contractView(contract, {
                  period,
                  days: history.get(row.id) ?? [],
                  book: books.get(row.id) ?? null,
                  pending: pending.get(row.id) ?? null,
                  bill: bill?.bill ?? null,
                })
              : null,
          };
        }),
      next:
        draft && (isContracted || draft.lines.length > 0)
          ? estimateOf(draft, contracts)
          : null,
      isOnHold: hold !== null,
      due: await this.dueOf(organizationId, today),
      ...billed,
    };
  }

  /** 次に確定する請求の月。今月の分がもう確定していれば、来月 */
  private async nextBilled(
    organizationId: string,
    today: string,
  ): Promise<BillingPeriod> {
    const current = billingPeriodOf(today);
    const issueOn = addDays(current.start, INVOICE_ISSUE_DAY - 1);
    const row = await this.transaction.db.invoices.findUnique({
      where: {
        organization_id_period_start: {
          organization_id: organizationId,
          period_start: new Date(`${current.start}T00:00:00Z`),
        },
      },
      select: { status: true },
    });
    if (row ? row.status !== 'draft' : today >= issueOn) {
      return nextPeriod(current);
    }
    return current;
  }

  private contractView(
    contract: Contract,
    input: {
      period: BillingPeriod;
      days: readonly Judgement[];
      book: VisitBook | null;
      pending: Pending | null;
      bill: StoreBill | null;
    },
  ): BillingContract {
    const plan = readPlan(contract);
    const { period, days, book, pending, bill } = input;
    const rules = (plan?.discountRules ?? []).flatMap((rule): BillingRule[] => {
      if (rule.kind !== 'eligibility') return [];
      const { isMet, unmetDays, graceDaysLeft } = ruleStateOf(
        days,
        rule.rule,
        rule.graceDays,
        period,
      );
      const last = days.findLast((day) => day.rule === rule.rule);
      return [
        {
          rule: rule.rule,
          name: rule.name,
          amountMinor: rule.amountMinor,
          state: !isMet ? 'unmet' : unmetDays === 0 ? 'met' : 'grace',
          graceDaysLeft,
          judgedOn: last?.date ?? null,
          checks: last?.checks ?? [],
        },
      ];
    });
    return {
      planName: contract.planName,
      status: contract.status,
      items: (plan?.recurringItems ?? [])
        .filter(
          (item) =>
            !item.isOptional || contract.enabledItems.includes(item.item),
        )
        .map((item) => item.name),
      startedOn: contract.startedOn,
      trialEndsOn: contract.trialEndsOn,
      cancelOn: contract.cancelOn,
      rules,
      visits: book && pending && visitsView(book, pending, bill, rules),
    };
  }

  /** 支払いの済んでいない、いちばん古い請求 */
  private async dueOf(
    organizationId: string,
    today: string,
  ): Promise<BillingDue | null> {
    const row = await this.transaction.db.invoices.findFirst({
      where: { organization_id: organizationId, status: 'open' },
      orderBy: { period_start: 'asc' },
    });
    if (!row) return null;
    const payBy = addDays(dateIn(row.finalized_at!), PAYMENT_DUE_DAYS);
    const { payment } = await this.customers.read(organizationId);
    const state = await this.stateOf(row.provider_invoice_id);
    const code = payment.last4 === null ? 'no_card' : state?.failureCode;
    return {
      invoiceId: row.id,
      periodStart: fromDateColumn(row.period_start),
      totalMinor: Number(row.total_minor),
      currency: row.currency,
      problem: problemOf(code ?? null),
      payBy,
      isOverdue: today > payBy,
    };
  }

  // ---- 請求書 ----

  async listInvoices(
    organizationId: string,
    input: { cursor?: string; limit: number },
  ): Promise<InvoiceList> {
    const cursor = decodeCursor(input.cursor);
    const rows = await this.transaction.db.invoices.findMany({
      where: {
        organization_id: organizationId,
        status: { not: 'draft' },
        ...(cursor
          ? { period_start: { lt: new Date(`${String(cursor[0])}T00:00:00Z`) } }
          : {}),
      },
      orderBy: { period_start: 'desc' },
      take: input.limit + 1,
    });
    const items = rows.slice(0, input.limit).map(summaryOf);
    return {
      items,
      nextCursor:
        rows.length > input.limit
          ? encodeCursor([items.at(-1)!.periodStart, items.at(-1)!.id])
          : null,
    };
  }

  async readInvoice(
    organizationId: string,
    invoiceId: string,
  ): Promise<InvoiceDetail> {
    const row = await this.invoices.find({
      id: invoiceId,
      organization_id: organizationId,
    });
    if (!row) throw notFound('NOT_FOUND');
    const state = await this.stateOf(row.provider_invoice_id);
    const period = billingPeriodOf(fromDateColumn(row.period_start));
    const used = previousPeriod(period);
    const lines = row.invoice_lines.map((line) => ({
      storeId: line.store_id ?? '',
      storeName: line.stores ? storeNameOf(line.stores) : '',
      amountMinor: Number(line.amount_minor),
      taxRateBp: line.tax_rate_bp,
      view: {
        kind: kindOf(line.rule, line.unit_milli !== null),
        item: line.item,
        rule: line.rule,
        name: line.name,
        quantity: Number(line.quantity),
        unitMilli: line.unit_milli === null ? null : Number(line.unit_milli),
        amountMinor: Number(line.amount_minor),
        taxRateBp: line.tax_rate_bp,
      } satisfies BillingLine,
    }));
    const lastDay = (end: string) => addDays(end, -1);
    return {
      ...summaryOf(row),
      number: state?.number ?? null,
      // 発行したときの記載は、決済会社の請求書が持つ。届かない間は、いまの設定で見せる
      issuer: state?.issuer ?? issuerNow(),
      billingName: state?.billingName ?? billingNameOf(row),
      recurring: { from: period.start, to: lastDay(period.end) },
      usage: { from: used.start, to: lastDay(used.end) },
      stores: groupByStore(lines),
      taxes: taxesOf(lines),
      subtotalMinor: Number(row.subtotal_minor),
      taxMinor: Number(row.tax_minor),
      pdfUrl: state?.pdfUrl ?? null,
      isMock: row.provider_invoice_id?.startsWith('in_mock_') ?? false,
    };
  }

  /** 決済会社につながらなくても、当社の控えだけで画面を出す */
  private async stateOf(
    providerInvoiceId: string | null,
  ): Promise<InvoiceState | null> {
    if (!providerInvoiceId) return null;
    try {
      return await this.gateways
        .ofInvoice(providerInvoiceId)
        .retrieveInvoice(providerInvoiceId);
    } catch (error) {
      if (isGatewayError(error)) return null;
      throw error;
    }
  }

  // ---- 来店の還元の内訳 ----

  async listVisits(
    organizationId: string,
    storeId: string,
    month: string | undefined,
  ): Promise<BillingVisitList> {
    const today = billingToday();
    const { db } = this.transaction;
    const period = await this.nextBilled(organizationId, today);
    const used = month ? billingPeriodOf(month) : previousPeriod(period);
    const contract = (
      await this.store.contracts(db, organizationId, period)
    ).find((row) => row.storeId === storeId && row.isLatest);
    if (!contract) throw notFound('NOT_FOUND');
    const book = await this.visits.read(db, contract);
    if (!book) return { month: used.start, items: [] };
    return {
      month: used.start,
      items: book.visits
        .filter(
          (visit) =>
            visit.isUsed &&
            visit.serviceDate >= used.start &&
            visit.serviceDate < used.end,
        )
        .map((visit) => {
          const last = book.rows.findLast((row) => row.useId === visit.useId);
          const verdict = book.verdicts.get(visit.useId);
          const isDeclined =
            last?.kind === 'visit_credit' && last.amountMinor === 0;
          const isCredited = last?.kind === 'visit_credit' && !isDeclined;
          return {
            useId: visit.useId,
            serviceDate: visit.serviceDate,
            partySize: visit.partySize,
            couponTitle: visit.couponTitle,
            state: isCredited
              ? ('credited' as const)
              : isDeclined || verdict?.state === 'excluded'
                ? ('excluded' as const)
                : verdict?.state === 'review'
                  ? ('review' as const)
                  : ('pending' as const),
            reason: isCredited
              ? null
              : isDeclined
                ? ('declined' as const)
                : verdict?.state === 'excluded'
                  ? verdict.reason
                  : null,
          };
        })
        .reverse(),
    };
  }
}

type Pending = { visits: number; amountMinor: number; review: number };
/** この請求に入る予定で、まだ記帳していない来店 */
function pendingOf(
  { rule, visits, verdicts, rows }: VisitBook,
  period: BillingPeriod,
  openPeriod: string,
): Pending {
  const waiting = visits.filter(
    (visit) =>
      visit.isUsed &&
      !rows.some((row) => row.useId === visit.useId) &&
      creditPeriodOf(visit.serviceDate, openPeriod) === period.start,
  );
  const count = (state: string) =>
    waiting.filter((visit) => verdicts.get(visit.useId)?.state === state)
      .length;
  return {
    visits: count('credit'),
    review: count('review'),
    amountMinor: count('credit') * rule.amountMinor,
  };
}

function visitsView(
  { rule }: VisitBook,
  pending: Pending,
  bill: StoreBill | null,
  rules: readonly BillingRule[],
): BillingVisits {
  const required = rules.find((entry) => entry.rule === rule.requiresRule);
  const credit = bill?.visitCredit ?? null;
  const earnedMinor = credit?.earnedMinor ?? pending.amountMinor;
  const capMinor = credit?.capMinor ?? 0;
  const per = rule.amountMinor;
  return {
    perVisitMinor: per,
    countedVisits: per === 0 ? 0 : Math.max(0, Math.round(earnedMinor / per)),
    pendingVisits: pending.visits,
    reviewVisits: pending.review,
    earnedMinor,
    capMinor,
    visitsToCap:
      per === 0 ? 0 : Math.max(0, Math.ceil((capMinor - earnedMinor) / per)),
    blockedBy: required?.state === 'unmet' ? required.name : null,
  };
}

function readPlan(contract: Contract) {
  try {
    return planOf(contract);
  } catch {
    // 料金の版の誤りは運営が直す。店舗の画面は、契約の名前だけで開けるようにする
    return null;
  }
}

function estimateOf(
  draft: InvoiceDraft,
  contracts: readonly Contract[],
): BillingEstimate {
  const nameOf = (storeId: string) =>
    contracts.find((row) => row.storeId === storeId)?.storeName ?? '';
  return {
    periodStart: draft.period.start,
    issueOn: addDays(draft.period.start, INVOICE_ISSUE_DAY - 1),
    stores: groupByStore(
      draft.lines.map((line) => ({
        storeId: line.storeId,
        storeName: nameOf(line.storeId),
        view: {
          kind: kindOf(line.rule, line.unitMilli !== null),
          item: line.item,
          rule: line.rule,
          name: line.name,
          quantity: line.quantity,
          unitMilli: line.unitMilli,
          amountMinor: line.amountMinor,
          taxRateBp: line.taxRateBp,
        },
      })),
    ),
    taxes: draft.taxes,
    subtotalMinor: draft.subtotalMinor,
    taxMinor: draft.taxMinor,
    totalMinor: draft.totalMinor,
  };
}

function kindOf(rule: string | null, isUsage: boolean): BillingLine['kind'] {
  if (rule === 'adjustment') return 'adjustment';
  if (rule !== null) return 'discount';
  return isUsage ? 'usage' : 'recurring';
}

function groupByStore(
  lines: readonly { storeId: string; storeName: string; view: BillingLine }[],
): BillingStoreLines[] {
  const stores = new Map<string, { name: string; lines: BillingLine[] }>();
  for (const line of lines) {
    const found = stores.get(line.storeId) ?? {
      name: line.storeName,
      lines: [],
    };
    found.lines.push(line.view);
    stores.set(line.storeId, found);
  }
  return [...stores].map(([storeId, row]) => ({
    storeId,
    name: row.name,
    subtotalMinor: row.lines.reduce((sum, line) => sum + line.amountMinor, 0),
    lines: row.lines,
  }));
}

const billingNameOf = (row: InvoiceRow) =>
  row.organizations.billing_customers?.billing_name ?? row.organizations.name;

function summaryOf(row: {
  id: string;
  period_start: Date;
  status: string;
  currency: string;
  total_minor: bigint;
  provider_invoice_id: string | null;
  finalized_at: Date | null;
  paid_at: Date | null;
}): InvoiceSummary {
  const totalMinor = Number(row.total_minor);
  const status: InvoiceStatus =
    row.status === 'paid'
      ? totalMinor === 0
        ? 'free'
        : 'paid'
      : row.status === 'void' || row.status === 'uncollectible'
        ? 'void'
        : row.provider_invoice_id === null
          ? 'processing'
          : 'unpaid';
  return {
    id: row.id,
    periodStart: fromDateColumn(row.period_start),
    status,
    currency: row.currency,
    totalMinor,
    issuedMs: row.finalized_at!.getTime(),
    paidMs: row.paid_at?.getTime() ?? null,
  };
}
