import { randomUUID } from 'node:crypto';
import type {
  BillingAdmin,
  BillingCardSession,
  BillingOverview,
  BillingVisitList,
  CardSetupResult,
  ContractInput,
  ContractList,
  InvoiceDetail,
  InvoiceList,
} from '@shared/contracts/billing';
import type { TestCard } from '@shared/contracts/payments';
import { billingPeriodOf } from '@shared/domain/billing';
import { addDays, toInstant } from '@shared/domain/serviceDate';
import { AuditService } from '../../src/core/business';
import { BillingJobs } from '../../src/v1/business/billing/billing-jobs.service';
import { BillingGateways } from '../../src/v1/business/billing/gateway/billing-gateways';
import { ProviderEvents } from '../../src/v1/business/payments/provider-events.service';
import { startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  createTestRestaurant,
  createTestStore,
  passSecondFactor,
  type TestStore,
} from './support/store';

// 金額・単価・率は、すべて架空の数。実際の料金は DB のデータにだけ置く
const BASE = 1000;
const LISTED = 200;
const LINKED = 300;
const PER_VISIT = 150;
const PROTECTED = 703;
const CALL_MILLI = 12_500;

const REAL_NOW = Date.now.bind(Date);
const at = (date: string, minute = 12 * 60) =>
  toInstant(date, minute, 'Asia/Tokyo').getTime();
const monthBefore = (start: string) =>
  billingPeriodOf(addDays(start, -1)).start;
/** 試験の «今月»。実際の今日より前の月で動かすので、画面からも読める */
const THIS_MONTH = billingPeriodOf(
  addDays(new Date(REAL_NOW()).toISOString().slice(0, 10), 0),
).start;
const M2 = monthBefore(THIS_MONTH);
const M1 = monthBefore(M2);
const M0 = monthBefore(M1);
const dayOf = (month: string, day: number) => addDays(month, day - 1);

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
}, 120_000);
afterEach(() => jest.restoreAllMocks());
afterAll(() => api.close());

const travelTo = (ms: number) =>
  jest.spyOn(Date, 'now').mockImplementation(() => ms);
/** その日の 03:10 に、毎日の処理を動かす */
async function runOn(date: string) {
  travelTo(at(date, 3 * 60 + 10));
  const result = await api.get(BillingJobs).daily();
  jest.restoreAllMocks();
  return result;
}

async function createPlan(
  extra: { listedChecks?: object[]; review?: object; currency?: string } = {},
): Promise<string> {
  const rule = (name: string, amount: number, checks: object[]) => ({
    rule: name,
    name: `割引 ${name}`,
    applies_to: 'base',
    amount_minor: amount,
    params: { kind: 'eligibility', grace_days: 30, checks },
  });
  const { id } = await api.db.plan_versions.create({
    data: {
      plan_code: `test_${randomUUID().slice(0, 8)}`,
      version: 1,
      name: '試験の契約',
      currency: extra.currency ?? 'JPY',
      published_at: new Date(),
      recurring_items: [
        { item: 'base', name: '予約台帳', amount_minor: BASE },
        {
          item: 'channel',
          name: '外部サイト連携',
          amount_minor: PROTECTED,
          is_optional: true,
          is_protected: true,
        },
      ],
      usage_rates: [
        { item: 'voice_call', name: '電話の応対', unit_milli: CALL_MILLI },
      ],
      discount_rules: [
        rule('listed', LISTED, extra.listedChecks ?? [{ check: 'verified' }]),
        rule('linked', LINKED, [
          { check: 'pos_days', min_bp: 8000, window_days: 10 },
        ]),
        {
          rule: 'visits',
          name: '来店の還元',
          applies_to: 'base',
          amount_minor: PER_VISIT,
          params: {
            kind: 'visit_credit',
            cap_bp: 10_000,
            unlinked_cap_bp: 5000,
            linked_rule: 'linked',
            requires_rule: 'listed',
            repeat_days: 60,
            review: extra.review ?? null,
          },
        },
      ],
    },
  });
  return id;
}

async function createOperator(role: 'admin' | 'support' = 'admin') {
  const user = createTestUser();
  await api.db.operators.create({ data: { user_id: user.userId, role } });
  await passSecondFactor(api, user);
  return {
    ...user,
    call: api.caller({ authorization: `Bearer ${user.token}` }),
  };
}
type Operator = Awaited<ReturnType<typeof createOperator>>;
type Shop = TestStore & {
  operator: Operator;
  planId: string;
  billing: (suffix?: string) => string;
};

const contractOf = (
  planVersionId: string,
  extra: Partial<ContractInput> = {},
): ContractInput => ({
  planVersionId,
  enabledItems: [],
  startedOn: M0,
  trialEndsOn: null,
  cancelOn: null,
  lockNo: null,
  ...extra,
});

/** 契約とカードのある店舗。条件 «listed» は満たした状態 */
async function openShop(
  options: {
    planId?: string;
    contract?: Partial<ContractInput>;
    card?: TestCard | null;
    isListed?: boolean;
  } = {},
): Promise<Shop> {
  const store = await createTestStore(api);
  await passSecondFactor(api, store.owner);
  await api.db.stores.update({
    where: { id: store.storeId },
    data: {
      restaurant_id: await createTestRestaurant(api, 'テスト食堂'),
      ...(options.isListed === false
        ? {}
        : { verification_status: 'verified', verified_at: new Date() }),
    },
  });
  const planId = options.planId ?? (await createPlan());
  const operator = await createOperator();
  const shop: Shop = {
    ...store,
    operator,
    planId,
    billing: (suffix = '') =>
      `/v1/business/organizations/${store.organizationId}/billing${suffix}`,
  };
  const reply = await operator.call(
    'put',
    `/v1/admin/billing/stores/${store.storeId}/contract`,
    contractOf(planId, options.contract),
  );
  expect(reply).toMatchObject({ status: 204 });
  // 契約した日の判定は «今日» の行なので、過去の月の試験の前に消す
  await api.db.eligibility_snapshots.deleteMany({
    where: { store_id: store.storeId },
  });
  if (options.card !== null) await saveCard(shop, options.card ?? 'success');
  return shop;
}

async function saveCard(shop: Shop, card: TestCard): Promise<CardSetupResult> {
  const session = await shop.owner.call<BillingCardSession>(
    'post',
    shop.billing('/card-setup'),
    {},
  );
  expect(session).toMatchObject({ status: 200, data: { isMock: true } });
  const reply = await shop.owner.call<CardSetupResult>(
    'post',
    shop.billing('/card-setup/test-card'),
    { setupId: session.data.setupId, card, isAuthenticationRefused: false },
  );
  expect(reply.status).toBe(200);
  return reply.data;
}

type VisitInput = {
  date: string;
  userId?: string | null;
  isUsed?: boolean;
  settledMs?: number;
};
/** クーポンを使った来店を 1 組作る */
async function visit(shop: TestStore, input: VisitInput): Promise<string> {
  const { storeId } = shop;
  const settledMs = input.settledMs ?? at(input.date, 21 * 60);
  const coupon =
    (await api.db.coupons.findFirst({ where: { store_id: storeId } })) ??
    (await api.db.coupons.create({
      data: {
        store_id: storeId,
        title: '最初の一品',
        benefit_kind: 'amount_off',
        benefit_minor: 100,
        valid_from: new Date(M0),
        valid_until: new Date('2099-01-01'),
        created_by: randomUUID(),
      },
    }));
  const reservation = await api.db.reservations.create({
    data: {
      store_id: storeId,
      code: randomUUID().slice(0, 8).toUpperCase(),
      status: 'left',
      party_size: 2,
      start_at: new Date(at(input.date, 19 * 60)),
      end_at: new Date(at(input.date, 21 * 60)),
      service_date: new Date(input.date),
      source: 'store_page',
    },
  });
  const { id } = await api.db.coupon_redemptions.create({
    data: {
      coupon_id: coupon.id,
      store_id: storeId,
      reservation_id: reservation.id,
      user_id: input.userId === undefined ? randomUUID() : input.userId,
      status: input.isUsed === false ? 'reserved' : 'settled',
      verified_by: 'staff',
      settled_at: new Date(settledMs),
    },
  });
  return id;
}
const cancelVisit = (id: string) =>
  api.db.coupon_redemptions.update({
    where: { id },
    data: { status: 'rejected', reject_reason: 'cancelled' },
  });

const ledgerOf = (storeId: string) =>
  api.db.credit_ledger.findMany({
    where: { store_id: storeId },
    orderBy: { id: 'asc' },
  });
const invoiceOf = (shop: TestStore, month: string) =>
  api.db.invoices.findFirst({
    where: {
      organization_id: shop.organizationId,
      period_start: new Date(month),
    },
    include: { invoice_lines: { orderBy: { sort_order: 'asc' } } },
  });
const unpaidNotes = async (shop: TestStore) => {
  const count = (action: string) =>
    api.db.audit_logs.count({
      where: { organization_id: shop.organizationId, action },
    });
  return {
    failed: await count('billing.payment_failed'),
    overdue: await count('billing.overdue'),
  };
};
/** `予約台帳 1000`・`割引 listed -200` の形 */
const linesOf = async (shop: TestStore, month: string) =>
  ((await invoiceOf(shop, month))?.invoice_lines ?? []).map(
    (line) => `${line.name} ${line.amount_minor}`,
  );
const read = async (shop: Shop) =>
  (await shop.owner.call<BillingOverview>('get', shop.billing())).data;

// ==== 毎月の請求 ====

describe('毎月の請求書', () => {
  test('1〜4 日は作り直すだけで、5 日に確定・発行・引き落としまで進み、何度動かしても 1 枚', async () => {
    const shop = await openShop({ contract: { enabledItems: ['channel'] } });
    await runOn(dayOf(M1, 2));
    expect(await invoiceOf(shop, M1)).toMatchObject({
      status: 'draft',
      provider_invoice_id: null,
    });

    await runOn(dayOf(M1, 5));
    const paid = (await invoiceOf(shop, M1))!;
    // 1000 - 200 + 703 = 1503。税は税率ごとに 1 回だけ切り捨てる
    expect(await linesOf(shop, M1)).toEqual([
      '予約台帳 1000',
      '割引 listed -200',
      '外部サイト連携 703',
    ]);
    expect(paid).toMatchObject({
      status: 'paid',
      subtotal_minor: 1503n,
      tax_minor: 150n,
      total_minor: 1653n,
    });
    expect(paid.provider_invoice_id).toMatch(/^in_mock_/);

    await runOn(dayOf(M1, 5));
    await runOn(dayOf(M1, 6));
    expect(await invoiceOf(shop, M1)).toEqual(paid);
    expect(
      await api.db.invoices.count({
        where: { organization_id: shop.organizationId },
      }),
    ).toBe(1);
    const state = await api
      .get(BillingGateways)
      .fake.retrieveInvoice(paid.provider_invoice_id!);
    expect(state).toMatchObject({
      status: 'paid',
      attempts: 1,
      totalMinor: 1653,
    });
  });

  test('毎日の処理が 5 日に動かなくても、次に動いた日に確定する', async () => {
    const shop = await openShop();
    await runOn(dayOf(M1, 9));
    expect(await invoiceOf(shop, M1)).toMatchObject({ status: 'paid' });
  });

  test('無料期間の間は請求書を作らない。月の途中で終わったら、次の月の 1 日から', async () => {
    const shop = await openShop({ contract: { trialEndsOn: dayOf(M1, 10) } });
    await runOn(dayOf(M1, 5));
    expect(await invoiceOf(shop, M1)).toBeNull();
    await runOn(dayOf(M2, 5));
    expect(await invoiceOf(shop, M2)).toMatchObject({ status: 'paid' });
  });

  test('解約した月は 1 か月分を請求し、翌月は使った分だけになる', async () => {
    const shop = await openShop();
    await api.db.subscriptions.updateMany({
      where: { store_id: shop.storeId },
      data: { cancel_at: new Date(at(dayOf(M1, 20), 0)) },
    });
    await runOn(dayOf(M1, 5));
    expect(await linesOf(shop, M1)).toEqual([
      '予約台帳 1000',
      '割引 listed -200',
    ]);
    await addCall(shop, dayOf(M1, 12));
    await runOn(dayOf(M2, 5));
    expect(await linesOf(shop, M2)).toEqual(['電話の応対 12']);
  });

  test('2 店舗の会社は 1 枚にまとまる。通貨の違う契約は一緒にできない', async () => {
    const shop = await openShop();
    const other = await api.db.stores.create({
      data: {
        organization_id: shop.organizationId,
        display_name: '二号店',
        store_settings: { create: {} },
        store_sync: { create: {} },
      },
    });
    const path = `/v1/admin/billing/stores/${other.id}/contract`;
    const foreign = await createPlan({ currency: 'USD' });
    expect(
      await shop.operator.call('put', path, contractOf(foreign)),
    ).toMatchObject({ status: 422, code: 'BILLING_CONTRACT_INVALID' });
    expect(
      await shop.operator.call('put', path, contractOf(shop.planId)),
    ).toMatchObject({ status: 204 });
    await runOn(dayOf(M1, 5));
    const invoice = (await invoiceOf(shop, M1))!;
    // 認証済みの店舗だけに割引が付く: (1000 - 200) + 1000
    expect(invoice).toMatchObject({
      subtotal_minor: 1800n,
      total_minor: 1980n,
    });
    const detail = await shop.owner.call<InvoiceDetail>(
      'get',
      shop.billing(`/invoices/${invoice.id}`),
    );
    expect(
      detail.data.stores.map((row) => [row.name, row.subtotalMinor]),
    ).toEqual([
      ['テスト食堂', 800],
      ['二号店', 1000],
    ]);
  });
});

/** 応対の終わった電話を 1 件 */
const addCall = (
  shop: TestStore,
  date: string,
  extra: Partial<{ outcome: string; ledger: string; channel: string }> = {},
) =>
  api.db.calls.create({
    data: {
      store_id: shop.storeId,
      channel: 'phone',
      mode: 'rule',
      ledger: 'real',
      outcome: 'booked',
      started_at: new Date(at(date)),
      ended_at: new Date(at(date) + 60_000),
      ...extra,
    },
  });

describe('使った量', () => {
  test('電話の応対は翌月に請求し、お試し・営業・不具合は数えず、取り込みは何度でも 1 件', async () => {
    const shop = await openShop();
    for (const day of [3, 4, 31])
      await addCall(shop, dayOf(M1, day > 28 ? 28 : day));
    await addCall(shop, dayOf(M1, 5), { ledger: 'mock' });
    await addCall(shop, dayOf(M1, 5), { channel: 'browser' });
    for (const outcome of ['sales', 'abandoned', 'error']) {
      await addCall(shop, dayOf(M1, 5), { outcome });
    }
    await runOn(dayOf(M2, 1));
    await runOn(dayOf(M2, 5));
    expect(
      await api.db.usage_records.count({ where: { store_id: shop.storeId } }),
    ).toBe(3);
    // 12.5 円 × 3 = 37.5 → まとめてから 1 回だけ切り捨てる
    expect(await linesOf(shop, M2)).toContain('電話の応対 37');
  });

  test('月の境目は店舗の時刻で分ける', async () => {
    const shop = await openShop();
    const last = addDays(M2, -1);
    for (const ms of [at(last, 23 * 60 + 59), at(M2, 1)]) {
      await api.db.calls.create({
        data: {
          store_id: shop.storeId,
          channel: 'phone',
          mode: 'rule',
          ledger: 'real',
          outcome: 'booked',
          started_at: new Date(ms),
          ended_at: new Date(ms + 1000),
        },
      });
    }
    await runOn(dayOf(M2, 5));
    expect(await linesOf(shop, M2)).toContain('電話の応対 12');
  });
});

// ==== 割引の条件 ====

describe('割引の条件', () => {
  test('外れて 30 日までは続き、31 日目の属する月から消える', async () => {
    const shop = await openShop();
    const { storeId } = shop;
    // M1 の 1 日まで満たし、2 日から外れる → 31 日目は翌月
    await runOn(M1);
    await api.db.stores.update({
      where: { id: storeId },
      data: { verification_status: 'pending' },
    });
    for (let day = dayOf(M1, 2); day <= dayOf(M2, 5); day = addDays(day, 1)) {
      await api.db.eligibility_snapshots.create({
        data: {
          store_id: storeId,
          date: new Date(day),
          rule: 'listed',
          is_met: false,
        },
      });
    }
    await runOn(dayOf(M1, 5));
    expect(await linesOf(shop, M1)).toContain('割引 listed -200');
    await runOn(dayOf(M2, 5));
    expect(await linesOf(shop, M2)).toEqual(['予約台帳 1000']);
  });

  test('POS とのつながり: 営業日の 8 割で届けば満たし、障害の日は店舗の責任にしない', async () => {
    const shop = await openShop();
    const { storeId } = shop;
    const connection = await api.db.channel_connections.create({
      data: {
        store_id: storeId,
        kind: 'pos',
        adapter: 'mock-pos',
        created_at: new Date(at(M1)),
      },
    });
    const ticket = (date: string) =>
      api.db.pos_tickets.create({
        data: {
          store_id: storeId,
          connection_id: connection.id,
          external_id: date,
          opened_at: new Date(at(date, 25 * 60)),
        },
      });
    // 深夜 1 時の会計は、前の日の営業
    for (let day = 1; day <= 20; day += 1) await ticket(dayOf(M1, day));
    const linked = async (date: string) => {
      await runOn(date);
      return api.db.eligibility_snapshots.findUniqueOrThrow({
        where: {
          store_id_date_rule: {
            store_id: storeId,
            date: new Date(date),
            rule: 'linked',
          },
        },
      });
    };
    expect(await linked(dayOf(M1, 21))).toMatchObject({
      is_met: true,
      is_excused: false,
    });
    await api.db.channel_connections.update({
      where: { id: connection.id },
      data: { status: 'error' },
    });
    expect(await linked(dayOf(M1, 22))).toMatchObject({ is_excused: true });
  });
});

// ==== 来店の還元 ====

describe('来店の還元', () => {
  test('翌月 4 日から確定し、同じ来店は何度動かしても 1 回。連携の行は減らず、台帳は 0 円を下回らない', async () => {
    const shop = await openShop({ contract: { enabledItems: ['channel'] } });
    for (let index = 0; index < 9; index += 1) {
      await visit(shop, { date: dayOf(M1, 10) });
    }
    await runOn(dayOf(M2, 3));
    expect(await ledgerOf(shop.storeId)).toHaveLength(0);
    await runOn(dayOf(M2, 4));
    await runOn(dayOf(M2, 4));
    await runOn(dayOf(M2, 5));
    expect(await ledgerOf(shop.storeId)).toHaveLength(9);
    // つながっていない店舗の上限は、残り 800 円の半分
    expect(await linesOf(shop, M2)).toEqual([
      '予約台帳 1000',
      '割引 listed -200',
      '来店の還元 -400',
      '外部サイト連携 703',
    ]);
  });

  test('店舗のメンバー・会員でない客・60 日以内の同じ人は、還元されない', async () => {
    const shop = await openShop();
    const regular = randomUUID();
    await visit(shop, { date: dayOf(M1, 3), userId: regular });
    const repeated = await visit(shop, {
      date: dayOf(M1, 20),
      userId: regular,
    });
    const own = await visit(shop, {
      date: dayOf(M1, 4),
      userId: shop.staff.userId,
    });
    const stranger = await visit(shop, { date: dayOf(M1, 5), userId: null });
    await visit(shop, { date: dayOf(M1, 6), isUsed: false });
    await runOn(dayOf(M2, 5));
    expect(await linesOf(shop, M2)).toContain('来店の還元 -150');

    const visits = await shop.owner.call<BillingVisitList>(
      'get',
      shop.billing(`/visits/${shop.storeId}?month=${M1}`),
    );
    const reasons = Object.fromEntries(
      visits.data.items.map((row) => [row.useId, row.reason]),
    );
    expect(reasons).toMatchObject({
      [repeated]: 'repeat',
      [own]: 'own_store',
      [stranger]: 'not_member',
    });
    expect(
      visits.data.items.filter((row) => row.state === 'credited'),
    ).toHaveLength(1);
  });

  test('確定の前に取り消された来店は還元されず、確定した後なら翌月に足し戻す', async () => {
    const shop = await openShop();
    const early = await visit(shop, { date: dayOf(M0, 5) });
    const late = await visit(shop, { date: dayOf(M0, 6) });
    await cancelVisit(early);
    await runOn(dayOf(M1, 5));
    expect(await linesOf(shop, M1)).toContain('来店の還元 -150');

    await cancelVisit(late);
    await runOn(dayOf(M1, 8));
    await runOn(dayOf(M2, 5));
    expect((await ledgerOf(shop.storeId)).map((row) => row.kind)).toEqual([
      'visit_credit',
      'reversal',
    ]);
    // 確定した請求書は変わらない
    expect(await linesOf(shop, M1)).toContain('来店の還元 -150');
    expect(await linesOf(shop, M2)).toEqual([
      '予約台帳 1000',
      '割引 listed -200',
      '来店の還元 150',
    ]);
  });

  test('不自然に続いた会計は保留し、運営が決めるまで還元しない', async () => {
    const planId = await createPlan({
      review: {
        new_account_days: 0,
        new_account_share_bp: 10_000,
        new_account_min: 100,
        rapid_minutes: 10,
        rapid_count: 3,
      },
    });
    const shop = await openShop({ planId });
    const start = at(dayOf(M1, 7), 20 * 60);
    const ids: string[] = [];
    for (const minute of [0, 3, 6]) {
      ids.push(
        await visit(shop, {
          date: dayOf(M1, 7),
          settledMs: start + minute * 60_000,
        }),
      );
    }
    await runOn(dayOf(M2, 4));
    expect(await ledgerOf(shop.storeId)).toHaveLength(0);
    const { data } = await shop.operator.call<BillingAdmin>(
      'get',
      '/v1/admin/billing',
    );
    const held = data.held.filter((row) => row.storeId === shop.storeId);
    expect(held.map((row) => row.reason)).toEqual(['rapid', 'rapid', 'rapid']);
    // 会計の順に並び、店舗に確認できる番号を持つ
    expect(held.map((row) => row.useId)).toEqual(ids);
    expect(held.every((row) => row.reservationCode.length > 0)).toBe(true);

    const decide = (id: string, isApproved: boolean) =>
      shop.operator.call('post', `/v1/admin/billing/visits/${id}/decision`, {
        isApproved,
      });
    expect(await decide(ids[0], true)).toMatchObject({ status: 204 });
    expect(await decide(ids[1], false)).toMatchObject({ status: 204 });
    expect(await decide(ids[0], true)).toMatchObject({ status: 409 });
    await runOn(dayOf(M2, 5));
    expect(
      (await ledgerOf(shop.storeId)).map((row) => Number(row.amount_minor)),
    ).toEqual([150, 0]);
    expect(await linesOf(shop, M2)).toContain('来店の還元 -150');
    // 店舗の人は、運営の口を使えない
    expect(await shop.owner.call('get', '/v1/admin/billing')).toMatchObject({
      status: 404,
    });
  });
});

// ==== 支払いと、途中で落ちたとき ====

describe('引き落とし', () => {
  test('断られたら 3・7・14 日後だけ試し直し、14 日を過ぎたら «支払いの遅れ»。払えば戻る', async () => {
    const shop = await openShop({ card: 'charge_declined' });
    const attempts = async () => {
      const row = (await invoiceOf(shop, M1))!;
      const { fake } = api.get(BillingGateways);
      return (await fake.retrieveInvoice(row.provider_invoice_id!)).attempts;
    };
    const status = async () =>
      (
        await api.db.subscriptions.findFirstOrThrow({
          where: { store_id: shop.storeId },
        })
      ).status;
    const seen: [number, number, string][] = [];
    for (const day of [5, 6, 8, 9, 12, 19, 20]) {
      await runOn(dayOf(M1, day));
      seen.push([day, await attempts(), await status()]);
    }
    expect(seen).toEqual([
      [5, 1, 'active'],
      [6, 1, 'active'],
      [8, 2, 'active'],
      [9, 2, 'active'],
      [12, 3, 'active'],
      [19, 4, 'active'],
      [20, 4, 'past_due'],
    ]);
    expect((await read(shop)).due).toMatchObject({
      problem: 'declined',
      isOverdue: true,
      totalMinor: 880,
    });

    // 通知のもとになる履歴は、引き落としの回数だけ
    expect(await unpaidNotes(shop)).toEqual({ failed: 4, overdue: 1 });

    // カードを替えると、止まっていた請求がその場で済む
    expect(await saveCard(shop, 'success')).toMatchObject({ isSaved: true });
    expect(await invoiceOf(shop, M1)).toMatchObject({ status: 'paid' });
    expect(await status()).toBe('active');
    expect((await read(shop)).due).toBeNull();
  });

  test('カードが無ければ引き落としを試さず、登録したときに払う', async () => {
    const shop = await openShop({ card: null });
    await runOn(dayOf(M1, 5));
    await runOn(dayOf(M1, 6));
    expect(await unpaidNotes(shop)).toEqual({ failed: 1, overdue: 0 });
    expect((await read(shop)).due).toMatchObject({ problem: 'no_card' });
    expect(await saveCard(shop, 'declined')).toMatchObject({
      isSaved: false,
      problem: 'declined',
    });
    await saveCard(shop, 'success');
    expect(await invoiceOf(shop, M1)).toMatchObject({ status: 'paid' });
  });

  test('発行した直後・引き落とした直後に落ちても、次の日に同じ 1 枚で続きから進む', async () => {
    const shop = await openShop();
    const { fake } = api.get(BillingGateways);
    const issue = fake.issueInvoice;
    // 相手には届いたが、番号を書き留める前に落ちた
    jest.spyOn(fake, 'issueInvoice').mockImplementationOnce(async (input) => {
      await issue(input);
      throw new Error('CRASHED');
    });
    travelTo(at(dayOf(M1, 5)));
    await api.get(BillingJobs).daily();
    jest.restoreAllMocks();
    expect(await invoiceOf(shop, M1)).toMatchObject({
      status: 'open',
      provider_invoice_id: null,
    });

    const pay = fake.payInvoice;
    jest.spyOn(fake, 'payInvoice').mockImplementationOnce(async (id, key) => {
      await pay(id, key);
      throw new Error('CRASHED');
    });
    travelTo(at(dayOf(M1, 6)));
    await api.get(BillingJobs).daily();
    jest.restoreAllMocks();
    const crashed = (await invoiceOf(shop, M1))!;
    expect(crashed.status).toBe('open');

    await runOn(dayOf(M1, 7));
    expect(await invoiceOf(shop, M1)).toMatchObject({ status: 'paid' });
    expect(
      await fake.retrieveInvoice(crashed.provider_invoice_id!),
    ).toMatchObject({ attempts: 1, status: 'paid' });
    const sheets = await api.db.provider_events.count({
      where: { payload: { path: ['invoiceId'], equals: crashed.id } },
    });
    expect(sheets).toBe(1);
  });

  test('同時に 2 つ動いても、請求書と還元は 1 つずつ', async () => {
    const shop = await openShop();
    await visit(shop, { date: dayOf(M0, 9) });
    travelTo(at(dayOf(M1, 5)));
    const jobs = api.get(BillingJobs);
    await Promise.all([jobs.daily(), jobs.daily(), jobs.daily()]);
    jest.restoreAllMocks();
    expect(await ledgerOf(shop.storeId)).toHaveLength(1);
    const row = (await invoiceOf(shop, M1))!;
    expect(row).toMatchObject({ status: 'paid', total_minor: 715n });
    expect(
      await api
        .get(BillingGateways)
        .fake.retrieveInvoice(row.provider_invoice_id!),
    ).toMatchObject({ attempts: 1 });
  });

  test('決済会社の合計が 1 円でも違えば、確定させずに運営に見せる', async () => {
    const shop = await openShop();
    const { fake } = api.get(BillingGateways);
    const issue = fake.issueInvoice;
    jest
      .spyOn(fake, 'issueInvoice')
      .mockImplementation((input) =>
        issue({ ...input, totalMinor: input.totalMinor + 1 }),
      );
    travelTo(at(dayOf(M1, 5)));
    await api.get(BillingJobs).daily();
    jest.restoreAllMocks();
    expect(await invoiceOf(shop, M1)).toMatchObject({
      status: 'open',
      provider_invoice_id: null,
    });
    const { data } = await shop.operator.call<BillingAdmin>(
      'get',
      '/v1/admin/billing',
    );
    expect(
      data.alerts.filter((row) => row.organizationId === shop.organizationId),
    ).toMatchObject([{ hold: 'provider_refused' }]);
  });

  test('決済会社からの通知でも、取り直して合わせる。店舗の口座の請求書では動かない', async () => {
    const shop = await openShop({ card: 'charge_declined' });
    await runOn(dayOf(M1, 5));
    const { provider_invoice_id: id } = (await invoiceOf(shop, M1))!;
    await api.get(BillingGateways).fake.setInvoice(id!, { status: 'paid' });
    const receive = (accountId: string | null) =>
      api.get(ProviderEvents).receive({
        id: `evt_${randomUUID()}`,
        type: 'invoice.paid',
        accountId,
        isLive: false,
        about: { kind: 'invoice', id: id! },
      });
    await receive('acct_other');
    expect(await invoiceOf(shop, M1)).toMatchObject({ status: 'open' });
    await receive(null);
    expect(await invoiceOf(shop, M1)).toMatchObject({ status: 'paid' });
  });

  // #2363 2 つの処理が重なる順序を固定する
  describe('2 つの処理が重なったとき', () => {
    /** DB の行の順番を待っている処理の数 */
    const waiting = async () => {
      const [{ count }] = await api.db.$queryRaw<{ count: number }[]>`
        SELECT count(*)::int AS count FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`;
      return count;
    };
    const until = async (isReady: () => Promise<boolean> | boolean) => {
      for (let count = 0; count < 100 && !(await isReady()); count++) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    };

    test('«支払いの遅れ» を調べている間に支払いが済んだら、遅れのまま残さない', async () => {
      const shop = await openShop({ card: 'charge_declined' });
      for (const day of [5, 8, 12, 19]) await runOn(dayOf(M1, day));
      const id = (await invoiceOf(shop, M1))!.provider_invoice_id!;
      let isPaid = false;
      let works: Promise<unknown>[] = [];
      await api.db.$transaction(async (tx) => {
        // 契約の行を握り、«遅れ» と書く直前で待たせる
        await tx.$queryRaw`SELECT id FROM payments.subscriptions
          WHERE store_id = ${shop.storeId}::uuid FOR UPDATE`;
        travelTo(at(dayOf(M1, 20), 3 * 60 + 10));
        const daily = api.get(BillingJobs).daily();
        await until(async () => (await waiting()) > 0);
        await api.get(BillingGateways).fake.setInvoice(id, { status: 'paid' });
        const event = {
          id: `evt_${randomUUID()}`,
          type: 'invoice.paid',
          accountId: null,
          isLive: false,
          about: { kind: 'invoice' as const, id },
        };
        const paying = api
          .get(ProviderEvents)
          .receive(event)
          .then(() => (isPaid = true));
        works = [daily, paying];
        await until(async () => isPaid || (await waiting()) > 1);
      });
      await Promise.all(works);
      jest.restoreAllMocks();
      expect(await invoiceOf(shop, M1)).toMatchObject({ status: 'paid' });
      const contract = await api.db.subscriptions.findFirstOrThrow({
        where: { store_id: shop.storeId },
      });
      expect(contract.status).toBe('active');
    });

    test('断られた引き落としを 2 つの処理が同時に残しても、履歴は 1 件', async () => {
      const shop = await openShop({ card: 'charge_declined' });
      const audit = api.get(AuditService);
      const original = audit.record.bind(audit) as AuditService['record'];
      const others: Promise<unknown>[] = [];
      jest.spyOn(audit, 'record').mockImplementation(async (...input) => {
        const isOurs =
          input[1].action === 'billing.payment_failed' &&
          input[1].organizationId === shop.organizationId;
        if (isOurs && others.length === 0) {
          // 数えた後・書く前に、もう 1 つの処理が来る
          let isDone = false;
          const second = api.get(BillingJobs).daily();
          others.push(second.then(() => (isDone = true)));
          await until(async () => isDone || (await waiting()) > 0);
        }
        return original(...input);
      });
      travelTo(at(dayOf(M1, 5)));
      await api.get(BillingJobs).daily();
      await Promise.all(others);
      jest.restoreAllMocks();
      expect(await unpaidNotes(shop)).toEqual({ failed: 1, overdue: 0 });
    });
  });
});

describe('調整と、発行を止める理由', () => {
  test('請求した後の減額は次の請求に入り、送り直しは 1 回。引ききれなければ発行を止める', async () => {
    const shop = await openShop();
    await runOn(dayOf(M1, 5));
    const adjust = (id: string, amountMinor: number) => {
      travelTo(at(dayOf(M1, 20)));
      return shop.operator
        .call('post', `/v1/admin/billing/stores/${shop.storeId}/adjustments`, {
          id,
          amountMinor,
          reason: '障害のお詫び',
        })
        .finally(() => jest.restoreAllMocks());
    };
    const id = randomUUID();
    expect(await adjust(id, 100)).toMatchObject({ status: 204 });
    expect(await adjust(id, 100)).toMatchObject({ status: 204 });
    await runOn(dayOf(M2, 1));
    expect(await linesOf(shop, M2)).toEqual([
      '予約台帳 1000',
      '割引 listed -200',
      '調整額 -100',
    ]);
    await adjust(randomUUID(), 5000);
    await runOn(dayOf(M2, 5));
    expect(await invoiceOf(shop, M2)).toMatchObject({ status: 'draft' });
    const { data } = await shop.operator.call<BillingAdmin>(
      'get',
      '/v1/admin/billing',
    );
    expect(
      data.alerts.filter((row) => row.organizationId === shop.organizationId),
    ).toMatchObject([{ hold: 'unused_adjustment' }]);
    // 請求書の一覧には、確定したものだけが出る
    const list = await shop.owner.call<InvoiceList>(
      'get',
      shop.billing('/invoices'),
    );
    expect(list.data.items.map((row) => row.periodStart)).toEqual([M1]);
  });

  test('全額が還元された月は請求せず、0 円の控えだけが残る', async () => {
    const shop = await openShop();
    await api.db.price_agreements.create({
      data: {
        store_id: shop.storeId,
        applies_to: 'base',
        amount_minor: -5000,
        label: '開店の応援',
        reason: '試験',
        effective_from: new Date(M0),
        effective_to: new Date(M2),
        approved_by: randomUUID(),
      },
    });
    await runOn(dayOf(M1, 5));
    expect(await invoiceOf(shop, M1)).toMatchObject({
      status: 'paid',
      total_minor: 0n,
      provider_invoice_id: null,
    });
    const list = await shop.owner.call<InvoiceList>(
      'get',
      shop.billing('/invoices'),
    );
    expect(list.data.items[0].status).toBe('free');
  });
});

// ==== 画面 ====

describe('契約と請求の画面', () => {
  test('見込み・条件・あと何組・確定待ちが、確定のときと同じ計算で出る', async () => {
    const planId = await createPlan({
      listedChecks: [{ check: 'verified' }, { check: 'photos', min: 5 }],
    });
    const shop = await openShop({ planId, isListed: true });
    const { storeId } = shop;
    await shop.operator.call(
      'put',
      `/v1/admin/billing/stores/${storeId}/contract`,
      contractOf(planId, { lockNo: 0 }),
    );
    let view = await read(shop);
    expect(view.isMock).toBe(true);
    expect(view.payment).toMatchObject({ method: 'card', brand: 'visa' });
    const [listed, linked] = view.stores[0].contract!.rules;
    expect(listed).toMatchObject({ state: 'unmet', amountMinor: LISTED });
    expect(listed.checks).toEqual([
      {
        check: 'verified',
        isMet: true,
        current: 1,
        need: expect.any(Number),
      },
      { check: 'photos', isMet: false, current: 0, need: 5 },
    ]);
    expect(linked.checks[0]).toMatchObject({ check: 'pos_days', isMet: false });
    expect(view.stores[0].contract!.visits).toMatchObject({
      blockedBy: '割引 listed',
    });
    expect(view.next).toMatchObject({ subtotalMinor: BASE, totalMinor: 1100 });

    await api.db.eligibility_snapshots.updateMany({
      where: { store_id: storeId, rule: 'listed' },
      data: { is_met: true },
    });
    // 次に請求する月の、前の月の来店
    const used = monthBefore(view.next!.periodStart);
    const today = view.today;
    await visit(shop, { date: used < today ? used : today });
    view = await read(shop);
    expect(view.stores[0].contract!.visits).toMatchObject({
      perVisitMinor: PER_VISIT,
      countedVisits: 1,
      pendingVisits: 1,
      earnedMinor: PER_VISIT,
      capMinor: 400,
      visitsToCap: 2,
      blockedBy: null,
    });
    expect(view.next).toMatchObject({ subtotalMinor: 650, totalMinor: 715 });
  });

  test('請求書は、適格請求書に要る記載をすべて持つ', async () => {
    const { env } = await import('../../src/core/config/env');
    Object.assign(env, {
      BILLING_ISSUER_NAME: '試験の発行者',
      BILLING_REGISTRATION_NUMBER: 'T1234567890123',
    });
    const shop = await openShop();
    await runOn(dayOf(M1, 5));
    Object.assign(env, {
      BILLING_ISSUER_NAME: undefined,
      BILLING_REGISTRATION_NUMBER: undefined,
    });
    const { id } = (await invoiceOf(shop, M1))!;
    const { data } = await shop.owner.call<InvoiceDetail>(
      'get',
      shop.billing(`/invoices/${id}`),
    );
    // 発行した後で設定が変わっても、記載は発行したときのまま
    expect(data).toMatchObject({
      issuer: { name: '試験の発行者', registrationNumber: 'T1234567890123' },
      billingName: 'テスト',
      number: expect.stringMatching(/^TEST-/),
      recurring: { from: M1, to: addDays(M2, -1) },
      usage: { from: M0, to: addDays(M1, -1) },
      taxes: [{ rateBp: 1000, taxableMinor: 800, taxMinor: 80 }],
      totalMinor: 880,
      isMock: true,
    });
  });

  test('ほかの会社・権限の無い人には見せず、ほかの会社の登録や請求書を動かせない', async () => {
    const shop = await openShop();
    const other = await openShop();
    await runOn(dayOf(M1, 5));
    const { id } = (await invoiceOf(shop, M1))!;
    expect(
      await other.owner.call('get', other.billing(`/invoices/${id}`)),
    ).toMatchObject({ status: 404 });
    expect(
      await other.owner.call('post', other.billing(`/invoices/${id}/pay`), {}),
    ).toMatchObject({ status: 404 });
    expect((await other.owner.call('get', shop.billing())).status).not.toBe(
      200,
    );
    expect((await shop.staff.call('get', shop.billing())).status).toBe(403);
    expect(
      (await shop.manager.call('post', shop.billing('/card-setup'), {})).status,
    ).toBe(403);
    const session = await shop.owner.call<BillingCardSession>(
      'post',
      shop.billing('/card-setup'),
      {},
    );
    expect(
      await other.owner.call('post', other.billing('/card-setup/finish'), {
        setupId: session.data.setupId,
      }),
    ).toMatchObject({ status: 404 });
  });

  test('宛名と送付先を変える', async () => {
    const shop = await openShop();
    const reply = await shop.owner.call<BillingOverview>(
      'put',
      shop.billing('/contact'),
      {
        name: '試験の経理部',
        email: 'Keiri@example.com',
        ccEmails: ['a@example.com', 'a@example.com'],
      },
    );
    expect(reply.data.contact).toEqual({
      name: '試験の経理部',
      defaultName: 'テスト',
      email: 'keiri@example.com',
      ccEmails: ['a@example.com'],
    });
    await runOn(dayOf(M1, 5));
    const { id } = (await invoiceOf(shop, M1))!;
    const { data } = await shop.owner.call<InvoiceDetail>(
      'get',
      shop.billing(`/invoices/${id}`),
    );
    expect(data.billingName).toBe('試験の経理部');
  });
});

describe('運営の契約の画面', () => {
  test('契約の作成・変更と、古い画面からの上書きの防止', async () => {
    const shop = await openShop();
    const path = `/v1/admin/billing/stores/${shop.storeId}/contract`;
    const put = (extra: Partial<ContractInput>) =>
      shop.operator.call('put', path, contractOf(shop.planId, extra));
    expect(await put({ lockNo: null })).toMatchObject({ status: 409 });
    expect(await put({ lockNo: 0, enabledItems: ['base'] })).toMatchObject({
      status: 422,
    });
    expect(await put({ lockNo: 0, cancelOn: M0 })).toMatchObject({
      status: 422,
    });
    expect(await put({ lockNo: 0, enabledItems: ['channel'] })).toMatchObject({
      status: 204,
    });
    const list = await shop.operator.call<ContractList>(
      'get',
      `/v1/admin/billing/contracts?q=${encodeURIComponent('テスト食堂')}&limit=100`,
    );
    const row = list.data.items.find((item) => item.storeId === shop.storeId);
    expect(row?.contract).toMatchObject({
      enabledItems: ['channel'],
      lockNo: 1,
      startedOn: M0,
    });
    const support = await createOperator('support');
    expect(
      (await support.call('put', path, contractOf(shop.planId))).status,
    ).not.toBe(204);
  });
});
