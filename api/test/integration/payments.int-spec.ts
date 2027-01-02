import { randomInt, randomUUID } from 'node:crypto';
import Stripe = require('stripe');
import type {
  GuestCreateResult,
  GuestHold,
} from '@shared/contracts/guestBooking';
import type { CouponView, CreateCouponInput } from '@shared/contracts/coupons';
import type {
  GuestPayPage,
  PaymentAccount,
  PaymentList,
  PolicyInput,
  PolicyList,
  ReservationPaymentDetail,
  TestCard,
} from '@shared/contracts/payments';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import type { ReservationPaymentStatus } from '@shared/domain/ledger/types';
import { ANY_BOOKING } from '@shared/domain/paymentPolicy';
import type { ReservationAction } from '@shared/domain/reservationStatus';
import { addDays } from '@shared/domain/serviceDate';
import { Prisma } from '../../../shared/prisma/client';
import type { ActorContext } from '../../src/core/business/actor';
import { BusinessContextService } from '../../src/core/business/business-context';
import { payLinkToken } from '../../src/core/business/secrets';
import { LedgerWriter, OutboxDispatcher } from '../../src/core/ledger';
import { BookingPayments } from '../../src/v1/business/payments/booking-payments';
import {
  GatewayRejectedError,
  GatewayUnavailableError,
} from '../../src/v1/business/payments/gateway/payment-gateway';
import { PaymentGateways } from '../../src/v1/business/payments/gateway/payment-gateways';
import { PaymentJobs } from '../../src/v1/business/payments/payment-jobs.service';
import { PaymentNotices } from '../../src/v1/business/payments/payment-notices';
import { PaymentsStore } from '../../src/v1/business/payments/payments.store';
import { ProviderEvents } from '../../src/v1/business/payments/provider-events.service';
import { Settlement } from '../../src/v1/business/payments/settlement.service';
import { NotificationsService } from '../../src/v1/notifications/notifications.service';
import { type Caller, startTestApi, type TestApi } from './support/api';
import {
  createTestStore,
  DATE,
  passSecondFactor,
  type TestStore,
} from './support/store';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const CONNECT_SECRET = 'whsec_test_connect';
const ACCOUNTS_SECRET = 'whsec_test_accounts';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
  const { env } = await import('../../src/core/config/env');
  Object.assign(env, {
    STRIPE_WEBHOOK_SECRET_CONNECT: CONNECT_SECRET,
    STRIPE_WEBHOOK_SECRET_ACCOUNTS: ACCOUNTS_SECRET,
  });
}, 120_000);
afterEach(() => jest.restoreAllMocks());
afterAll(() => api.close());

// ==== 道具 ====

/** 時刻を進める。鍵の期限に触れないよう、進めている間は口を通さず Service を呼ぶ */
const travelTo = (ms: number) =>
  jest.spyOn(Date, 'now').mockImplementation(() => ms);
const drain = async () => {
  await new Promise((resolve) => setTimeout(resolve, 20));
  await api.get(OutboxDispatcher).drain();
};
const guestCall = (): Caller =>
  api.caller({
    'x-forwarded-for': `10.${randomInt(250)}.${randomInt(250)}.${randomInt(250)}`,
    'accept-language': 'ja',
  });

const RULE: PolicyInput = {
  name: '席だけの予約',
  kind: 'card_guarantee',
  conditions: { ...ANY_BOOKING, courseIds: [], daysOfWeek: [] },
  amountMinor: 1000,
  amountPer: 'person',
  tiers: [
    { unit: 'day', before: 1, rateBp: 3000 },
    { unit: 'day', before: 0, rateBp: 5000 },
  ],
  noShowRateBp: 10_000,
  averageSpendMinor: null,
  basisNote: 'お一人の平均から',
  autoChargeAfterHours: null,
};

type Shop = TestStore & { accountId: string; policyId: string };
/** カードを受け付けられる店。口座も決まりも、店の画面と同じ口から作る */
async function openShop(
  rule: Partial<PolicyInput> = {},
  tables = 3,
): Promise<Shop> {
  const store = await createTestStore(api, { tables });
  await passSecondFactor(api, store.owner);
  await passSecondFactor(api, store.manager);
  const base = `/v1/business/organizations/${store.organizationId}/payment-account`;
  const link = await store.owner.call('post', `${base}/onboarding-link`, {});
  expect(link).toMatchObject({ status: 200 });
  const opened = await store.owner.call('post', `${base}/mock-state`, {
    status: 'active',
  });
  expect(opened).toMatchObject({ status: 200 });
  const policy = await store.manager.call<PolicyList>(
    'post',
    store.path('/payment-policies'),
    { ...RULE, ...rule },
  );
  expect(policy).toMatchObject({ status: 201 });
  const account = await api.db.accounts.findFirstOrThrow({
    where: { organization_id: store.organizationId },
  });
  return {
    ...store,
    accountId: account.provider_account_id,
    policyId: policy.data.items[0].id,
  };
}

async function write(
  store: TestStore,
  command: LedgerCommand,
  channel: 'web' | 'staff' = 'staff',
  actor: ActorContext = { kind: 'guest', userId: null },
) {
  const result = await api.get(LedgerWriter).write({
    storeId: store.storeId,
    serviceDate: DATE,
    mutationId: randomUUID(),
    command,
    channel,
    actor,
  });
  expect(result.code).toBe('ok');
  return result;
}
const act = (
  store: TestStore,
  id: string,
  action: ReservationAction,
  extra: { cancelledBy?: 'guest' | 'store' } = {},
) => write(store, { type: 'reservation.action', id, action, ...extra });

type Booking = { id: string; token: string; call: Caller };
/** 席を押さえて、カードの画面が開く所まで */
async function hold(
  store: Shop,
  extra: { partySize?: number; startMs?: number } = {},
): Promise<Booking> {
  const command = store.newReservation({
    source: 'store_page',
    hold: true,
    ...extra,
  });
  await write(store, command, 'web');
  const step = await api.get(BookingPayments).begin({
    storeId: store.storeId,
    reservationId: command.id,
    agreedPolicyId: store.policyId,
  });
  return { id: command.id, token: step!.payToken, call: guestCall() };
}
const payPath = (token: string, suffix = '') =>
  `/v1/booking/pay/${token}${suffix}`;
async function enterCard(
  { token, call }: Booking,
  card: TestCard = 'success',
): Promise<GuestPayPage> {
  const session = await call('post', payPath(token, '/session'), {
    isAgreed: true,
  });
  expect(session).toMatchObject({ status: 200, data: { isMock: true } });
  const page = await call<GuestPayPage>('post', payPath(token, '/test-card'), {
    card,
  });
  expect(page).toMatchObject({ status: 200 });
  return page.data;
}
async function book(
  store: Shop,
  card: TestCard = 'success',
  extra: Parameters<typeof hold>[1] = {},
): Promise<Booking> {
  const booking = await hold(store, extra);
  await enterCard(booking, card);
  return booking;
}

const reservation = (id: string) =>
  api.db.reservations.findUniqueOrThrow({ where: { id } });
const rows = (id: string) =>
  api.db.payments.findMany({
    where: { ref_id: id },
    orderBy: { created_at: 'asc' },
  });
const mainOf = async (id: string) =>
  (await rows(id)).findLast((row) => row.purpose !== 'cancellation_fee')!;
const feeOf = async (id: string) =>
  (await rows(id)).findLast((row) => row.purpose === 'cancellation_fee')!;
const detailPath = (store: TestStore, id: string) =>
  store.path(`/reservations/${id}/payment`);
const feePath = (store: TestStore, id: string) =>
  store.path(`/reservations/${id}/cancellation-fee`);
const openInbox = async (id: string) =>
  (
    await api.db.inbox_items.findMany({
      where: { reservation_id: id, status: 'open', kind: 'payment' },
    })
  ).map((item) => (item.payload as { code: string }).code);
const run = <T>(work: () => Promise<T>) =>
  api
    .get(BusinessContextService)
    .runAs({ kind: 'system', job: 'payment' }, work);

/** 決済会社になりすまして通知を送る。署名の作り方は本物と同じ */
async function notify(
  endpoint: 'connect' | 'accounts',
  event: object,
  options: { secret?: string; timestamp?: number } = {},
) {
  const payload = JSON.stringify(event);
  const signature = new Stripe('sk_test_x').webhooks.generateTestHeaderString({
    payload,
    secret:
      options.secret ??
      (endpoint === 'connect' ? CONNECT_SECRET : ACCOUNTS_SECRET),
    timestamp: options.timestamp,
  });
  return api.caller({
    'stripe-signature': signature,
    'content-type': 'application/json',
  })('post', `/v1/webhooks/stripe/${endpoint}`, payload as never);
}
const eventOf = (
  shop: { accountId: string },
  type: string,
  object: object,
  id = `evt_${randomUUID()}`,
) => ({
  id,
  type,
  account: shop.accountId,
  livemode: false,
  data: { object },
});

// ==== ここから ====

describe('カードを預かる → 決まる', () => {
  let shop: Shop;
  beforeAll(async () => {
    shop = await openShop();
  }, 120_000);

  it('決まりを見せ、同意と文の控えを残し、カードが通ると予約が決まる', async () => {
    const terms = await api.get(BookingPayments).termsFor({
      storeId: shop.storeId,
      startMs: shop.at(18),
      serviceDate: DATE,
      partySize: 2,
      courses: [],
    });
    expect(terms).toMatchObject({
      policyId: shop.policyId,
      kind: 'card_guarantee',
      dueNowMinor: 0,
      maxFeeMinor: 2000,
    });

    const booking = await hold(shop);
    const before = await booking.call<GuestPayPage>(
      'get',
      payPath(booking.token),
    );
    expect(before.data).toMatchObject({
      purpose: 'booking',
      state: 'open',
      dueNowMinor: 0,
      maxFeeMinor: 2000,
      isMock: true,
      problem: null,
      reservation: { status: 'hold', partySize: 2 },
    });
    // 同意していないのにカードを入れられない
    const early = await booking.call(
      'post',
      payPath(booking.token, '/test-card'),
      { card: 'success' },
    );
    expect(early).toMatchObject({ status: 409, code: 'PAYMENT_STATE_CHANGED' });
    const refused = await booking.call(
      'post',
      payPath(booking.token, '/session'),
      { isAgreed: false },
    );
    expect(refused.status).toBe(400);

    const page = await enterCard(booking);
    expect(page).toMatchObject({
      state: 'done',
      card: { brand: 'visa', last4: '0003' },
      reservation: { status: 'confirmed' },
    });
    expect(await reservation(booking.id)).toMatchObject({
      status: 'confirmed',
      payment_status: 'card_saved',
    });
    const main = await mainOf(booking.id);
    expect(main).toMatchObject({ status: 'card_saved', card_last4: '0003' });
    const snapshot = main.terms_snapshot as Record<string, string>;
    expect(snapshot.shown_text).toContain('テスト食堂');
    expect(snapshot.ip).toMatch(/^10\./);
    const consent = await api.db.guest_consents.findFirstOrThrow({
      where: { reservation_id: booking.id, kind: 'cancel_policy' },
    });
    expect(consent).toMatchObject({
      version: shop.policyId,
      text_sha256: snapshot.shown_text_sha256,
      is_granted: true,
    });
  });

  it('お知らせの受信の同意とクーポンは、カードの登録がある予約でも記録する。入力をやり直すと最後の回答だけを残す', async () => {
    const store = await createTestStore(api, { isDemo: true });
    await passSecondFactor(api, store.manager);
    const policy = await store.manager.call<PolicyList>(
      'post',
      store.path('/payment-policies'),
      RULE,
    );
    const call = guestCall();
    const held = await call<GuestHold>(
      'post',
      `/v1/restaurants/${store.storeId}/booking/holds`,
      { id: randomUUID(), startMs: store.at(18), partySize: 2 },
    );
    expect(held).toMatchObject({ status: 201 });
    const { id, token } = held.data;
    const confirm = (marketingOptIn: boolean, couponId?: string) =>
      call<GuestCreateResult>('post', `/v1/booking/${token}/confirm`, {
        name: '見本 花子',
        phoneE164: '+819000001234',
        email: 'hanako@example.com',
        agreedPolicyId: policy.data.items[0].id,
        marketingOptIn,
        couponId,
      });
    const consents = () =>
      api.db.guest_consents.findMany({
        where: { reservation_id: id, kind: 'marketing' },
        select: { version: true, is_granted: true, created_at: true },
      });
    const [granted, repeated] = [await confirm(true), await confirm(true)];
    expect(granted.data).toMatchObject({
      status: 'hold',
      payment: { kind: 'card_guarantee' },
    });
    expect(repeated).toMatchObject({ status: 200 });
    expect(await consents()).toEqual([
      { version: '1', is_granted: true, created_at: expect.any(Date) },
    ]);
    expect(await confirm(false)).toMatchObject({ status: 200 });
    expect(await consents()).toEqual([]);

    // 連絡先が同じままでも、選び直したクーポンを記録する
    const coupon = await store.manager.call<CouponView>(
      'post',
      store.path('/coupons'),
      {
        id: randomUUID(),
        title: '最初の一杯',
        benefitKind: 'item',
        benefitMinor: 500,
        percentBp: null,
        minSpendMinor: 2500,
        perPartyLimit: 1,
        audience: 'all',
        reuseDays: 0,
        validFrom: addDays(DATE, -7),
        validUntil: addDays(DATE, 7),
      } satisfies CreateCouponInput,
    );
    expect(coupon.status).toBe(201);
    const chosen = () =>
      api.db.coupon_redemptions.findMany({
        where: { reservation_id: id },
        select: { coupon_id: true },
      });
    expect(await confirm(false, coupon.data.id)).toMatchObject({ status: 200 });
    expect(await chosen()).toEqual([{ coupon_id: coupon.data.id }]);
    expect(await confirm(false)).toMatchObject({ status: 200 });
    expect(await chosen()).toEqual([]);
  });

  it('断られたら理由を出し、同じ画面で別のカードを入れ直せる', async () => {
    const booking = await hold(shop);
    const declined = await enterCard(booking, 'declined');
    expect(declined).toMatchObject({ state: 'open', problem: 'declined' });
    expect(await reservation(booking.id)).toMatchObject({ status: 'hold' });
    expect(await enterCard(booking)).toMatchObject({
      state: 'done',
      problem: null,
    });
  });

  it('同じ予約で何度始めても手続きは 1 つ。人数を変えると新しい額で作り直す', async () => {
    const booking = await hold(shop);
    const input = {
      storeId: shop.storeId,
      reservationId: booking.id,
      agreedPolicyId: shop.policyId,
    };
    const again = await api.get(BookingPayments).begin(input);
    expect(again!.payToken).toBe(booking.token);
    expect(await rows(booking.id)).toHaveLength(1);

    await write(
      shop,
      {
        type: 'reservation.update',
        id: booking.id,
        changes: { partySize: 4 },
      },
      'web',
    );
    const changed = await api.get(BookingPayments).begin(input);
    expect(changed!.payToken).not.toBe(booking.token);
    const old = await booking.call('get', payPath(booking.token));
    expect(old.data).toMatchObject({ state: 'closed' });
    const page = await booking.call('get', payPath(changed!.payToken));
    expect(page.data).toMatchObject({ state: 'open', maxFeeMinor: 4000 });
  });

  it('見せた決まりと版が違えば始めない', async () => {
    const command = shop.newReservation({ source: 'store_page', hold: true });
    await write(shop, command, 'web');
    const begin = api.get(BookingPayments).begin({
      storeId: shop.storeId,
      reservationId: command.id,
      agreedPolicyId: randomUUID(),
    });
    await expect(begin).rejects.toMatchObject({ status: 409 });
  });

  it('時間切れと «カードが通った» が同時でも、席が空いていれば決まり、無ければカードを外す', async () => {
    const small = await openShop({}, 1);
    const revived = await hold(small);
    await revived.call('post', payPath(revived.token, '/session'), {
      isAgreed: true,
    });
    const cancelHold = (id: string) =>
      write(small, {
        type: 'reservation.action',
        id,
        action: 'cancel',
        cancelledBy: 'store',
        cancelReason: 'hold_expired',
      });
    const { fake } = api.get(PaymentGateways);
    const pay = async (id: string) => {
      const main = await mainOf(id);
      await fake.enterCard(
        {
          accountId: small.accountId,
          kind: 'setup',
          id: main.provider_setup_id!,
        },
        'success',
        false,
      );
    };
    await pay(revived.id);
    await cancelHold(revived.id);
    await drain();
    const page = await revived.call('post', payPath(revived.token, '/sync'));
    expect(page.data).toMatchObject({ state: 'done' });
    expect(await reservation(revived.id)).toMatchObject({
      status: 'confirmed',
      payment_status: 'card_saved',
    });

    // 席が埋まってしまった
    const late = await hold(small, { partySize: 4 });
    await late.call('post', payPath(late.token, '/session'), {
      isAgreed: true,
    });
    await cancelHold(late.id);
    await write(small, small.newReservation({ partySize: 4 }));
    await pay(late.id);
    const lost = await late.call('post', payPath(late.token, '/sync'));
    expect(lost.data).toMatchObject({ state: 'expired' });
    expect(await reservation(late.id)).toMatchObject({ status: 'cancelled' });
    expect(await mainOf(late.id)).toMatchObject({ status: 'released' });
  });

  it('形の違う鍵・知らない鍵は «無い»', async () => {
    const call = guestCall();
    for (const token of ['x', `nbp_${'a'.repeat(43)}`]) {
      expect(await call('get', payPath(token))).toMatchObject({ status: 404 });
    }
  });
});

describe('キャンセル料', () => {
  let shop: Shop;
  beforeAll(async () => {
    shop = await openShop();
  }, 120_000);

  it('来なかった予約は、人が押すまで請求しない。2 度押しでも 1 回だけ', async () => {
    const booking = await book(shop);
    const start = shop.at(18);
    travelTo(start + HOUR);
    await act(shop, booking.id, 'no_show');
    await drain();
    jest.restoreAllMocks();
    expect(await reservation(booking.id)).toMatchObject({
      payment_status: 'fee_pending',
    });
    const detail = await shop.staff.call<ReservationPaymentDetail>(
      'get',
      detailPath(shop, booking.id),
    );
    expect(detail.data).toMatchObject({
      fee: { feeMinor: 2000, reason: 'charged' },
      feePayment: null,
      actions: {
        charge: { suggestedMinor: 2000, maxMinor: 2000 },
        waive: true,
        refund: null,
      },
    });
    expect(detail.data.agreed!.lines.join()).toContain('2,000');

    // スタッフは押せない
    const body = { action: 'charge', amountMinor: 2000 };
    const path = feePath(shop, booking.id);
    expect(await shop.staff.call('post', path, body)).toMatchObject({
      status: 403,
    });
    // 同意した額を越えられない
    const over = await shop.manager.call('post', path, {
      action: 'charge',
      amountMinor: 2001,
    });
    expect(over).toMatchObject({ status: 422, code: 'AMOUNT_OUT_OF_RANGE' });

    const replies = await Promise.all([
      shop.manager.call<ReservationPaymentDetail>('post', path, body),
      shop.manager.call<ReservationPaymentDetail>('post', path, body),
    ]);
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
    const fees = (await rows(booking.id)).filter(
      (row) => row.purpose === 'cancellation_fee',
    );
    expect(fees).toHaveLength(1);
    expect(fees[0]).toMatchObject({ status: 'succeeded' });
    expect(Number(fees[0].captured_minor)).toBe(2000);
    expect(await reservation(booking.id)).toMatchObject({
      status: 'no_show',
      payment_status: 'fee_paid',
    });
    // 終わったのでカードは外してある
    expect(await mainOf(booking.id)).toMatchObject({ status: 'released' });

    // もう受け取っているので «来なかった» を戻せない
    const undo = await api.get(LedgerWriter).write({
      storeId: shop.storeId,
      serviceDate: DATE,
      mutationId: randomUUID(),
      command: {
        type: 'reservation.action',
        id: booking.id,
        action: 'undo_no_show',
      },
      channel: 'staff',
      actor: { kind: 'system', job: 'test' },
    });
    expect(undo.outcome).toBe('rejected');
  });

  it('決まりを直しても、前に受けた予約は同意した額のまま。安くするのは自由', async () => {
    const own = await openShop();
    const booking = await book(own);
    const list = await own.manager.call<PolicyList>(
      'get',
      own.path('/payment-policies'),
    );
    const [item] = list.data.items;
    const { id: _id, policyKey, version, publishedMs: _at, ...rest } = item;
    const saved = await own.manager.call<PolicyList>(
      'post',
      own.path(`/payment-policies/${policyKey}/versions`),
      { ...rest, amountMinor: 9000, baseVersion: version },
    );
    expect(saved.data.items).toMatchObject([
      { policyKey, version: 2, amountMinor: 9000 },
    ]);
    const stale = await own.manager.call(
      'post',
      own.path(`/payment-policies/${policyKey}/versions`),
      { ...rest, baseVersion: version },
    );
    expect(stale).toMatchObject({ status: 409, code: 'EDITED_BY_OTHERS' });

    travelTo(own.at(19));
    await act(own, booking.id, 'no_show');
    await drain();
    jest.restoreAllMocks();
    const reply = await own.manager.call<ReservationPaymentDetail>(
      'post',
      feePath(own, booking.id),
      { action: 'charge', amountMinor: 500, reason: '常連さん' },
    );
    expect(reply.data).toMatchObject({
      paymentStatus: 'fee_paid',
      fee: { feeMinor: 2000 },
      feePayment: { amountMinor: 500, capturedMinor: 500 },
    });
  });

  it('早い取り消しは 0 円で、カードをすぐ外す。店の都合も 0 円', async () => {
    const early = await book(shop);
    const preview = await api.get(BookingPayments).cancelPreview({
      storeId: shop.storeId,
      reservationId: early.id,
    });
    expect(preview).toMatchObject({
      fee: { feeMinor: 0 },
      next: { feeMinor: 600 },
    });
    await act(shop, early.id, 'cancel', { cancelledBy: 'guest' });
    await drain();
    expect(await reservation(early.id)).toMatchObject({
      payment_status: 'released',
    });

    const store = await book(shop);
    travelTo(shop.at(12));
    await act(shop, store.id, 'cancel', { cancelledBy: 'store' });
    await drain();
    expect(await reservation(store.id)).toMatchObject({
      payment_status: 'released',
    });
  });

  it('免除すると、送ったリンクも使えなくなり、カードを外す', async () => {
    const booking = await book(shop, 'authentication_always');
    travelTo(shop.at(19));
    await act(shop, booking.id, 'no_show');
    await drain();
    jest.restoreAllMocks();
    const path = feePath(shop, booking.id);
    const asked = await shop.manager.call<ReservationPaymentDetail>(
      'post',
      path,
      { action: 'charge', amountMinor: 2000 },
    );
    expect(asked.data).toMatchObject({
      paymentStatus: 'fee_pending',
      feePayment: {
        status: 'requires_action',
        failureCode: 'authentication_required',
      },
    });
    const url = asked.data.actions.link!.url;
    expect(url).toMatch(/\/pay\/nbp_/);
    const token = url.split('/').at(-1)!;
    const waived = await shop.manager.call<ReservationPaymentDetail>(
      'post',
      path,
      { action: 'waive', reason: 'お詫び' },
    );
    expect(waived.data).toMatchObject({
      paymentStatus: 'waived',
      actions: { charge: null, waive: false, link: null },
    });
    const page = await guestCall()('get', payPath(token));
    expect(page.data).toMatchObject({ purpose: 'fee', state: 'closed' });
    expect(await mainOf(booking.id)).toMatchObject({ status: 'released' });
  });

  it('本人確認が要るカードは、客がリンクから払うと «受け取り済み» になる', async () => {
    const booking = await book(shop, 'authentication_always');
    travelTo(shop.at(19));
    await act(shop, booking.id, 'no_show');
    await drain();
    jest.restoreAllMocks();
    const asked = await shop.manager.call<ReservationPaymentDetail>(
      'post',
      feePath(shop, booking.id),
      { action: 'charge', amountMinor: 2000 },
    );
    const token = asked.data.actions.link!.url.split('/').at(-1)!;
    const guest = { id: booking.id, token, call: guestCall() };
    const page = await guest.call<GuestPayPage>('get', payPath(token));
    expect(page.data).toMatchObject({
      purpose: 'fee',
      state: 'open',
      dueNowMinor: 2000,
    });
    expect(await enterCard(guest)).toMatchObject({ state: 'done' });
    expect(await reservation(booking.id)).toMatchObject({
      payment_status: 'fee_paid',
    });
    expect(await openInbox(booking.id)).toEqual([]);
  });

  it('残高不足は日をあけて試し、それでも同じ請求 1 本のまま', async () => {
    const booking = await book(shop, 'insufficient_funds');
    travelTo(shop.at(19));
    await act(shop, booking.id, 'no_show');
    await drain();
    jest.restoreAllMocks();
    const asked = await shop.manager.call<ReservationPaymentDetail>(
      'post',
      feePath(shop, booking.id),
      { action: 'charge', amountMinor: 2000 },
    );
    expect(asked.data).toMatchObject({
      paymentStatus: 'fee_pending',
      feePayment: { status: 'pending', failureCode: 'insufficient_funds' },
      actions: { charge: null, waive: true },
    });
    const jobs = api.get(PaymentJobs);
    await jobs.tick();
    expect(await feeOf(booking.id)).toMatchObject({ status: 'pending' });
    travelTo(Date.now() + DAY + MINUTE);
    await jobs.tick();
    expect(await feeOf(booking.id)).toMatchObject({ status: 'succeeded' });
    expect(
      (await rows(booking.id)).filter(
        (row) => row.purpose === 'cancellation_fee',
      ),
    ).toHaveLength(1);
  });

  it('使えないカード → リンクの期限切れ → 請求できなかった、まで進み、受信箱に残る', async () => {
    const booking = await book(shop, 'charge_declined');
    travelTo(shop.at(19));
    await act(shop, booking.id, 'no_show');
    await drain();
    const jobs = api.get(PaymentJobs);
    const settlement = api.get(Settlement);
    await run(async () => {
      const money = (await settlement.settle(booking.id))!;
      const fee = await settlement.createFee(money, 2000, null);
      await settlement.chargeFee(fee!, money);
    });
    expect(await feeOf(booking.id)).toMatchObject({
      status: 'requires_action',
    });
    travelTo(shop.at(19) + 15 * DAY);
    await jobs.hourly();
    expect(await feeOf(booking.id)).toMatchObject({ status: 'failed' });
    expect(await reservation(booking.id)).toMatchObject({
      payment_status: 'fee_failed',
    });
    expect(await openInbox(booking.id)).toContain('fee_failed');
    // 同意の文に書いた 30 日を過ぎたら、カードも外す
    travelTo(shop.at(19) + 31 * DAY);
    await jobs.hourly();
    expect(await mainOf(booking.id)).toMatchObject({ status: 'released' });
  });

  it('決め忘れは翌日に知らせ、決まると受信箱から下りる', async () => {
    const booking = await book(shop);
    travelTo(shop.at(19));
    await act(shop, booking.id, 'no_show');
    await drain();
    const jobs = api.get(PaymentJobs);
    await jobs.hourly();
    expect(await openInbox(booking.id)).toEqual([]);
    travelTo(shop.at(19) + 15 * HOUR);
    await jobs.hourly();
    await jobs.hourly();
    expect(await openInbox(booking.id)).toEqual(['fee_decision']);
    jest.restoreAllMocks();

    const list = await shop.staff.call<PaymentList>(
      'get',
      shop.path('/reservation-payments?view=todo'),
    );
    expect(list.data.items.map((item) => item.reservationId)).toContain(
      booking.id,
    );
    expect(list.data.todoCount).toBeGreaterThanOrEqual(1);
    await shop.manager.call('post', feePath(shop, booking.id), {
      action: 'waive',
    });
    expect(await openInbox(booking.id)).toEqual([]);
    const after = await shop.staff.call<PaymentList>(
      'get',
      shop.path('/reservation-payments'),
    );
    expect(after.data.items.map((item) => item.reservationId)).not.toContain(
      booking.id,
    );
  });

  it('来なかったのが押し間違いなら、請求の前は戻せて、カードはそのまま', async () => {
    const booking = await book(shop);
    travelTo(shop.at(18, 40));
    await act(shop, booking.id, 'no_show');
    await drain();
    await act(shop, booking.id, 'undo_no_show');
    await drain();
    expect(await reservation(booking.id)).toMatchObject({
      status: 'confirmed',
      payment_status: 'card_saved',
    });
    expect(await feeOf(booking.id)).toBeUndefined();
  });

  it('自動で請求する決まりなら、時間がたつと人が押さなくても請求する', async () => {
    const auto = await openShop({ autoChargeAfterHours: 24 });
    const booking = await book(auto);
    travelTo(auto.at(19));
    await act(auto, booking.id, 'no_show');
    await drain();
    expect(await feeOf(booking.id)).toBeUndefined();
    travelTo(auto.at(18) + 25 * HOUR);
    await api.get(PaymentJobs).hourly();
    expect(await feeOf(booking.id)).toMatchObject({ status: 'succeeded' });
  });

  it('来店した予約のカードは、帰って 1 日で外す', async () => {
    const booking = await book(shop);
    travelTo(shop.at(18));
    await act(shop, booking.id, 'seat');
    await act(shop, booking.id, 'pay');
    await act(shop, booking.id, 'leave');
    await drain();
    expect(await mainOf(booking.id)).toMatchObject({ status: 'card_saved' });
    travelTo(shop.at(18) + 25 * HOUR);
    await api.get(PaymentJobs).hourly();
    expect(await mainOf(booking.id)).toMatchObject({ status: 'released' });
    expect(await reservation(booking.id)).toMatchObject({
      status: 'left',
      payment_status: 'released',
    });
  });
});

describe('前払い（与信 → 確定 → 返金）', () => {
  let shop: Shop;
  beforeAll(async () => {
    shop = await openShop({ name: '前払い', kind: 'prepay' });
  }, 120_000);

  it('席が決まってから確定し、早い取り消しは全額を 1 回だけ返す', async () => {
    const booking = await hold(shop);
    const page = await enterCard(booking);
    expect(page).toMatchObject({ state: 'done', dueNowMinor: 2000 });
    expect(await reservation(booking.id)).toMatchObject({
      status: 'confirmed',
      payment_status: 'captured',
    });
    expect(Number((await mainOf(booking.id)).captured_minor)).toBe(2000);

    await act(shop, booking.id, 'cancel', { cancelledBy: 'guest' });
    await Promise.all([
      drain(),
      run(() => api.get(Settlement).settle(booking.id)),
      run(() => api.get(Settlement).settle(booking.id)),
    ]);
    const refunds = await api.db.refunds.findMany({
      where: { payments: { ref_id: booking.id } },
    });
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({
      status: 'succeeded',
      reason: 'guest_cancelled',
    });
    expect(Number(refunds[0].amount_minor)).toBe(2000);
    expect(await reservation(booking.id)).toMatchObject({
      payment_status: 'refunded',
    });
  });

  it('店の残高が足りない返金は «手続き中»。後から断られたら店に伝え、間をおいて 1 回だけ頼み直す', async () => {
    const own = await openShop({ name: '前払い', kind: 'prepay' });
    const booking = await book(own);
    const main = await mainOf(booking.id);
    const { fake } = api.get(PaymentGateways);
    const ref = {
      accountId: own.accountId,
      kind: 'payment' as const,
      id: main.provider_payment_id!,
    };
    const rows = () =>
      api.db.refunds.findMany({
        where: { payment_id: main.id },
        orderBy: { created_at: 'asc' },
        select: { status: true },
      });
    const failLater = async () => {
      await fake.finishRefunds(ref, 'failed');
      const event = eventOf(own, 'refund.failed', {
        id: 're_1',
        payment_intent: ref.id,
      });
      await notify('connect', event);
    };
    await fake.setBalanceShort(own.accountId, true);
    await act(own, booking.id, 'cancel', { cancelledBy: 'store' });
    await drain();
    expect(await rows()).toEqual([{ status: 'pending' }]);
    const waiting = await own.manager.call<ReservationPaymentDetail>(
      'get',
      own.path(`/reservations/${booking.id}/payment`),
    );
    expect(waiting.data).toMatchObject({
      paymentStatus: 'refunded',
      refunds: [{ status: 'pending', amountMinor: 2000 }],
    });

    await failLater();
    expect(await rows()).toEqual([{ status: 'failed' }]);
    expect(await openInbox(booking.id)).toEqual(['refund_failed']);
    expect(await reservation(booking.id)).toMatchObject({
      payment_status: 'captured',
    });
    // 通知が重なっても・見回りが来ても、すぐには頼み直さない
    await run(() => api.get(Settlement).sync(main.id));
    expect(await rows()).toEqual([{ status: 'failed' }]);

    await fake.setBalanceShort(own.accountId, false);
    travelTo(Date.now() + 7 * 3_600_000);
    await run(() => api.get(Settlement).sync(main.id));
    await run(() => api.get(Settlement).sync(main.id));
    jest.restoreAllMocks();
    expect(await rows()).toEqual([
      { status: 'failed' },
      { status: 'succeeded' },
    ]);
    expect(await reservation(booking.id)).toMatchObject({
      payment_status: 'refunded',
    });
    expect(await openInbox(booking.id)).toEqual([]);
  });

  it('当日の取り消しは、決まりの分だけ残して返す。店が残りも返せる', async () => {
    const booking = await book(shop);
    travelTo(shop.at(12));
    const preview = await api.get(BookingPayments).cancelPreview({
      storeId: shop.storeId,
      reservationId: booking.id,
    });
    expect(preview).toMatchObject({
      fee: { feeMinor: 1000 },
      refund: { refundMinor: 1000, keptMinor: 1000 },
    });
    // 取り消した人が確認ページで見る額。返金の手続きの前と後で変わらない
    const settlement = () =>
      api.get(BookingPayments).settlementOf({
        storeId: shop.storeId,
        reservationId: booking.id,
      });
    expect(await settlement()).toBeNull();
    await act(shop, booking.id, 'cancel', { cancelledBy: 'guest' });
    const shown = { fee: 'paid', feeMinor: 1000, refundMinor: 1000 };
    expect(await settlement()).toMatchObject(shown);
    await drain();
    jest.restoreAllMocks();
    expect(await reservation(booking.id)).toMatchObject({
      payment_status: 'partially_refunded',
    });
    expect(await settlement()).toMatchObject(shown);

    const main = await mainOf(booking.id);
    const path = shop.path(`/payments/${main.id}/refunds`);
    const over = { id: randomUUID(), amountMinor: 1001, reason: 'adjustment' };
    expect(await shop.manager.call('post', path, over)).toMatchObject({
      status: 422,
      code: 'AMOUNT_OUT_OF_RANGE',
    });
    const body = { id: randomUUID(), amountMinor: 1000, reason: 'adjustment' };
    for (let i = 0; i < 2; i++) {
      const reply = await shop.manager.call<ReservationPaymentDetail>(
        'post',
        path,
        body,
      );
      expect(reply.data).toMatchObject({
        paymentStatus: 'refunded',
        main: { refundedMinor: 2000 },
        actions: { refund: null },
      });
    }
    expect(await settlement()).toMatchObject({
      fee: 'none',
      refundMinor: 2000,
    });
    // ほかの店の人には «無い»
    const other = await createTestStore(api);
    await passSecondFactor(api, other.manager);
    const stolen = await other.manager.call(
      'post',
      other.path(`/payments/${main.id}/refunds`),
      { ...body, id: randomUUID() },
    );
    expect(stolen.status).toBe(404);
  });

  it('返事をする店では、返事まで確定しない。断ると請求の跡を残さず放す', async () => {
    const own = await openShop({ name: '前払い', kind: 'prepay' });
    await api.db.store_settings.update({
      where: { store_id: own.storeId },
      data: { web_confirm_mode: 'request' },
    });
    const [declined, accepted] = [await book(own), await book(own)];
    for (const { id } of [declined, accepted]) {
      expect(await reservation(id)).toMatchObject({
        status: 'requested',
        payment_status: 'authorized',
      });
      expect(Number((await mainOf(id)).captured_minor)).toBe(0);
    }
    await act(own, declined.id, 'decline');
    await act(own, accepted.id, 'confirm');
    await drain();
    expect(await mainOf(declined.id)).toMatchObject({ status: 'released' });
    expect(await mainOf(accepted.id)).toMatchObject({ status: 'succeeded' });
    expect(await reservation(accepted.id)).toMatchObject({
      payment_status: 'captured',
    });
  });

  it('押さえた枠が消える 1 日前を、返事の期限にする（7 日で切れるカード）', async () => {
    const own = await openShop({ name: '前払い', kind: 'prepay' });
    await api.db.store_settings.update({
      where: { store_id: own.storeId },
      data: { web_confirm_mode: 'request' },
    });
    const booking = await hold(own);
    const shown = await booking.call<GuestPayPage>(
      'get',
      payPath(booking.token),
    );
    expect(shown.data).toMatchObject({ isRequest: true });
    await booking.call('post', payPath(booking.token, '/session'), {
      isAgreed: true,
    });
    const { fake } = api.get(PaymentGateways);
    const main = await mainOf(booking.id);
    const ref = {
      accountId: own.accountId,
      kind: 'payment' as const,
      id: main.provider_payment_id!,
    };
    await fake.enterCard(ref, 'success', false);
    const captureBeforeMs = Date.now() + 2 * DAY;
    const row = await api.db.provider_events.findUniqueOrThrow({
      where: { id: `mock:${ref.id}` },
    });
    await fake.write(ref.id, {
      ...(row.payload as never as Parameters<typeof fake.write>[1]),
      captureBeforeMs,
    } as never);
    await booking.call('post', payPath(booking.token, '/sync'));
    const after = await reservation(booking.id);
    expect(after.status).toBe('requested');
    expect(after.request_expires_at!.getTime()).toBeLessThanOrEqual(
      captureBeforeMs - DAY,
    );
  });

  it('来なかった前払いは受け取ったまま。1 日おいてから差額だけ返す', async () => {
    const own = await openShop({
      name: '前払い',
      kind: 'prepay',
      noShowRateBp: 8000,
    });
    const booking = await book(own);
    travelTo(own.at(19));
    await act(own, booking.id, 'no_show');
    await drain();
    expect(await reservation(booking.id)).toMatchObject({
      payment_status: 'captured',
    });
    travelTo(own.at(18) + 25 * HOUR);
    await api.get(PaymentJobs).hourly();
    const main = await mainOf(booking.id);
    expect(Number(main.refunded_minor)).toBe(400);
  });
});

describe('決済会社からの通知', () => {
  let shop: Shop;
  beforeAll(async () => {
    shop = await openShop();
  }, 120_000);

  it('署名が無い・違う・古い通知は 400。控えも残さない', async () => {
    const event = eventOf(shop, 'setup_intent.succeeded', { id: 'seti_x' });
    const bad = await notify('connect', event, { secret: 'whsec_other' });
    const old = await notify('connect', event, {
      timestamp: Math.floor(Date.now() / 1000) - 600,
    });
    const none = await api.caller()('post', '/v1/webhooks/stripe/connect', {});
    const unknown = await notify('platform' as never, event);
    expect([bad, old, none, unknown].map((reply) => reply.status)).toEqual([
      400, 400, 400, 404,
    ]);
    expect(
      await api.db.provider_events.findUnique({ where: { id: event.id } }),
    ).toBeNull();
  });

  it('画面が閉じられても、通知だけで予約が決まる。同じ通知が 2 回・逆の順で来ても 1 回ぶん', async () => {
    const booking = await hold(shop);
    await booking.call('post', payPath(booking.token, '/session'), {
      isAgreed: true,
    });
    const main = await mainOf(booking.id);
    const object = { id: main.provider_setup_id!, metadata: {} };
    await api
      .get(PaymentGateways)
      .fake.enterCard(
        { accountId: shop.accountId, kind: 'setup', id: object.id },
        'success',
        false,
      );
    const succeeded = eventOf(shop, 'setup_intent.succeeded', object);
    const created = eventOf(shop, 'setup_intent.created', object);
    const replies = await Promise.all([
      notify('connect', succeeded),
      notify('connect', succeeded),
    ]);
    // «作られた» があとから届いても、済んだ予約を戻さない
    replies.push(await notify('connect', created));
    expect(replies.map((reply) => reply.status)).toEqual([200, 200, 200]);
    expect(await reservation(booking.id)).toMatchObject({
      status: 'confirmed',
      payment_status: 'card_saved',
    });
    const events = await api.db.reservation_events.findMany({
      where: { reservation_id: booking.id, kind: 'confirmed' },
    });
    expect(events).toHaveLength(1);
    const stored = await api.db.provider_events.findUniqueOrThrow({
      where: { id: succeeded.id },
    });
    expect(stored).toMatchObject({
      attempts: 1,
      payload: { kind: 'setup', id: object.id },
    });
    expect(stored.processed_at).not.toBeNull();
  });

  it('ほかの店の口座から来た通知では動かない。本番モードの通知も捨てる', async () => {
    const other = await openShop();
    const booking = await hold(shop);
    await booking.call('post', payPath(booking.token, '/session'), {
      isAgreed: true,
    });
    const main = await mainOf(booking.id);
    const object = { id: main.provider_setup_id! };
    await api
      .get(PaymentGateways)
      .fake.enterCard(
        { accountId: shop.accountId, kind: 'setup', id: object.id },
        'success',
        false,
      );
    await notify('connect', eventOf(other, 'setup_intent.succeeded', object));
    await notify('connect', {
      ...eventOf(shop, 'setup_intent.succeeded', object),
      livemode: true,
    });
    expect(await reservation(booking.id)).toMatchObject({ status: 'hold' });
  });

  it('店が決済会社の画面で直接返金したら、台帳が追いかける', async () => {
    const own = await openShop({ name: '前払い', kind: 'prepay' });
    const booking = await book(own);
    const main = await mainOf(booking.id);
    await api.get(PaymentGateways).fake.refund({
      accountId: own.accountId,
      kind: 'payment',
      id: main.provider_payment_id!,
      refundId: '',
      amountMinor: 700,
      idempotencyKey: randomUUID(),
    });
    await notify(
      'connect',
      eventOf(own, 'charge.refunded', {
        id: 'ch_1',
        payment_intent: main.provider_payment_id,
      }),
    );
    expect(await reservation(booking.id)).toMatchObject({
      status: 'confirmed',
      payment_status: 'partially_refunded',
    });
    const [refund] = await api.db.refunds.findMany({
      where: { payment_id: main.id },
    });
    expect(refund).toMatchObject({ reason: 'external', status: 'succeeded' });
  });

  it('不審請求は、予約の状態を変えずに印と期限を出す', async () => {
    const own = await openShop({ name: '前払い', kind: 'prepay' });
    const booking = await book(own);
    const main = await mainOf(booking.id);
    const { fake } = api.get(PaymentGateways);
    const dispute = {
      type: 'dispute' as const,
      id: `dp_${randomUUID()}`,
      amountMinor: 2000,
      status: 'needs_response',
      reason: 'fraudulent',
      evidenceDueMs: Date.now() + 7 * DAY,
    };
    const send = async () =>
      notify(
        'connect',
        eventOf(own, 'charge.dispute.updated', {
          id: dispute.id,
          payment_intent: main.provider_payment_id,
        }),
      );
    await fake.write(dispute.id, dispute);
    await send();
    expect(await reservation(booking.id)).toMatchObject({
      status: 'confirmed',
      is_disputed: true,
    });
    expect(await openInbox(booking.id)).toEqual(['disputed']);
    const list = await own.manager.call<PaymentList>(
      'get',
      own.path('/reservation-payments'),
    );
    expect(list.data).toMatchObject({
      todoCount: 1,
      items: [{ reservationId: booking.id, isDisputed: true }],
    });
    await fake.write(dispute.id, { ...dispute, status: 'won' });
    await send();
    expect(await reservation(booking.id)).toMatchObject({ is_disputed: false });
  });

  it('口座が止まった通知で、新しい予約のカードを預からなくなる', async () => {
    const own = await openShop();
    const booking = await book(own);
    const { fake } = api.get(PaymentGateways);
    await fake.setAccountState(own.accountId, 'restricted');
    const reply = await notify('accounts', {
      id: `evt_${randomUUID()}`,
      type: 'v2.core.account[requirements].updated',
      livemode: false,
      related_object: { id: own.accountId, type: 'v2.core.account' },
    });
    expect(reply.status).toBe(200);
    const account = await own.owner.call<PaymentAccount>(
      'get',
      `/v1/business/organizations/${own.organizationId}/payment-account`,
    );
    expect(account.data).toMatchObject({
      status: 'restricted',
      canCharge: false,
    });
    const terms = await api.get(BookingPayments).termsFor({
      storeId: own.storeId,
      startMs: own.at(18),
      serviceDate: DATE,
      partySize: 2,
      courses: [],
    });
    expect(terms).toMatchObject({ kind: 'none', dueNowMinor: 0 });
    // もう預かっているカードの予約は、そのまま見られる
    expect(await reservation(booking.id)).toMatchObject({
      payment_status: 'card_saved',
    });
  });

  it('処理に失敗した通知は、見回りがやり直す', async () => {
    const booking = await hold(shop);
    await booking.call('post', payPath(booking.token, '/session'), {
      isAgreed: true,
    });
    const main = await mainOf(booking.id);
    const { fake } = api.get(PaymentGateways);
    await fake.enterCard(
      {
        accountId: shop.accountId,
        kind: 'setup',
        id: main.provider_setup_id!,
      },
      'success',
      false,
    );
    const broken = jest
      .spyOn(fake, 'retrieve')
      .mockRejectedValueOnce(new Error('network'));
    const event = eventOf(shop, 'setup_intent.succeeded', {
      id: main.provider_setup_id,
    });
    expect(await notify('connect', event)).toMatchObject({ status: 200 });
    expect(broken).toHaveBeenCalled();
    expect(await reservation(booking.id)).toMatchObject({ status: 'hold' });
    travelTo(Date.now() + 5 * MINUTE);
    await api.get(PaymentJobs).tick();
    expect(await reservation(booking.id)).toMatchObject({
      status: 'confirmed',
    });
  });
});

describe('決まりと口座', () => {
  it('上から見て最初に当たった決まりを使い、並べ替えと停止が効く', async () => {
    const shop = await openShop();
    const base = shop.path('/payment-policies');
    const group = await shop.manager.call<PolicyList>('post', base, {
      ...RULE,
      name: '5 名から',
      conditions: { ...RULE.conditions, minParty: 5 },
      amountMinor: 3000,
    });
    expect(group.data.items.map((item) => item.name)).toEqual([
      '5 名から',
      '席だけの予約',
    ]);
    const maxFee = async (partySize: number) =>
      (
        await api.get(BookingPayments).termsFor({
          storeId: shop.storeId,
          startMs: shop.at(18),
          serviceDate: DATE,
          partySize,
          courses: [],
        })
      )?.maxFeeMinor ?? null;
    expect([await maxFee(2), await maxFee(5)]).toEqual([2000, 15_000]);

    const keys = group.data.items.map((item) => item.policyKey);
    const swapped = await shop.manager.call('put', `${base}/order`, {
      policyKeys: [...keys].reverse(),
    });
    expect(swapped.status).toBe(200);
    expect(await maxFee(5)).toBe(5000);
    const missing = await shop.manager.call('put', `${base}/order`, {
      policyKeys: [keys[0]],
    });
    expect(missing).toMatchObject({ status: 409, code: 'EDITED_BY_OTHERS' });
    for (const key of keys) {
      const stopped = await shop.manager.call('delete', `${base}/${key}`);
      expect(stopped.status).toBe(200);
    }
    expect(await maxFee(2)).toBeNull();

    // 直せる人だけ・二段階を通した人だけ
    expect(await shop.staff.call('post', base, RULE)).toMatchObject({
      status: 403,
    });
    await api.db.member_sessions.deleteMany({
      where: { user_id: shop.manager.userId },
    });
    expect(await shop.manager.call('post', base, RULE)).toMatchObject({
      status: 403,
      code: 'SECOND_FACTOR_REQUIRED',
    });
  });

  it('おかしい決まりは公開できない', async () => {
    const shop = await openShop();
    const reply = await shop.manager.call(
      'post',
      shop.path('/payment-policies'),
      { ...RULE, noShowRateBp: 1000 },
    );
    expect(reply).toMatchObject({
      status: 422,
      code: 'PAYMENT_POLICY_INVALID',
    });
  });

  it('口座は会社に 1 つ。審査の進みと足りないものが見え、外した店はカードを預からない', async () => {
    const store = await createTestStore(api);
    await passSecondFactor(api, store.owner);
    const base = `/v1/business/organizations/${store.organizationId}/payment-account`;
    const read = async () =>
      (await store.owner.call<PaymentAccount>('get', base)).data;
    expect(await read()).toMatchObject({ status: 'none', isMock: true });
    expect(await store.manager.call('get', base)).toMatchObject({
      status: 403,
    });

    const links = await Promise.all([
      store.owner.call('post', `${base}/onboarding-link`, {}),
      store.owner.call('post', `${base}/onboarding-link`, {}),
    ]);
    expect(links.map((link) => link.status)).toEqual([200, 200]);
    expect(
      await api.db.accounts.count({
        where: { organization_id: store.organizationId },
      }),
    ).toBe(1);
    const pending = await read();
    expect(pending.status).toBe('pending');
    expect(pending.missing.length).toBeGreaterThan(0);
    expect(pending.stores).toMatchObject([{ isLinked: true }]);

    const active = await store.owner.call<PaymentAccount>(
      'post',
      `${base}/mock-state`,
      { status: 'active' },
    );
    expect(active.data).toMatchObject({ status: 'active', canCharge: true });
    const weekly = await store.owner.call<PaymentAccount>('patch', base, {
      payoutSchedule: 'weekly',
    });
    expect(weekly.data).toMatchObject({ payoutSchedule: 'weekly' });
    // 前に使えていた口座が «情報不足» になったら、開きかけではなく «止まっている»
    const back = await store.owner.call<PaymentAccount>(
      'post',
      `${base}/mock-state`,
      { status: 'pending' },
    );
    expect(back.data).toMatchObject({ status: 'restricted' });

    const none = await store.owner.call<PaymentAccount>(
      'put',
      `${base}/stores`,
      { storeIds: [] },
    );
    expect(none.data.stores).toMatchObject([{ isLinked: false }]);
    const other = await createTestStore(api);
    expect(
      await store.owner.call('put', `${base}/stores`, {
        storeIds: [other.storeId],
      }),
    ).toMatchObject({ status: 404 });

    // 接続が切れた口座は続きから開けない。新しい口座を作り、店をつなぎ直す
    const cut = await store.owner.call<PaymentAccount>(
      'post',
      `${base}/mock-state`,
      { status: 'disconnected' },
    );
    expect(cut.data).toMatchObject({ status: 'disconnected' });
    await store.owner.call('post', `${base}/onboarding-link`, {});
    const again = await read();
    expect(again).toMatchObject({ status: 'pending', canCharge: false });
    expect(again.stores).toMatchObject([{ isLinked: true }]);
    expect(
      await api.db.accounts.count({
        where: { organization_id: store.organizationId },
      }),
    ).toBe(2);
  });

  it('練習用の店は、口座を作らなくてもすぐ試せる', async () => {
    const store = await createTestStore(api, { isDemo: true });
    await passSecondFactor(api, store.manager);
    const list = await store.manager.call<PolicyList>(
      'post',
      store.path('/payment-policies'),
      RULE,
    );
    expect(list.data).toMatchObject({
      isMock: true,
      account: { canCharge: true },
    });
    const booking = await book({
      ...store,
      accountId: 'acct_mock_practice',
      policyId: list.data.items[0].id,
    });
    expect(await reservation(booking.id)).toMatchObject({
      status: 'confirmed',
      payment_status: 'card_saved',
    });
  });
});

/** 予約の状態 × 決済の状態。1 行を «預かり» と «前払い» の両方で、口から順に動かす */
describe('予約の動きと決済の状態の表', () => {
  type Move = {
    /** 来店日の時刻。無ければ «いま»（無料で取り消せる間） */
    hour?: number;
    action: ReservationAction;
    by?: 'guest' | 'store';
  };
  type Outcome = ReservationPaymentStatus | 'payment_open';
  type Row = {
    name: string;
    /** 返事をする店 */
    isRequest?: boolean;
    /** カードの入力の前で止める */
    isUnpaid?: boolean;
    moves?: Move[];
    status: string;
    card: Outcome;
    prepay: Outcome;
  };
  const seat: Move = { hour: 18, action: 'seat' };
  const pay: Move = { hour: 20, action: 'pay' };
  const leave: Move = { hour: 20, action: 'leave' };
  const noShow: Move = { hour: 18.7, action: 'no_show' };
  const early: Move = { action: 'cancel', by: 'guest' };
  const TABLE: Row[] = [
    {
      name: '仮押さえ',
      isUnpaid: true,
      status: 'hold',
      card: 'pending',
      prepay: 'pending',
    },
    {
      name: '仮押さえ → 確定',
      status: 'confirmed',
      card: 'card_saved',
      prepay: 'captured',
    },
    {
      name: '仮押さえ → 返事待ち',
      isRequest: true,
      status: 'requested',
      card: 'card_saved',
      prepay: 'authorized',
    },
    {
      name: '返事待ち → 確定',
      isRequest: true,
      moves: [{ action: 'confirm' }],
      status: 'confirmed',
      card: 'card_saved',
      prepay: 'captured',
    },
    {
      name: '返事待ち → 却下',
      isRequest: true,
      moves: [{ action: 'decline' }],
      status: 'cancelled',
      card: 'released',
      prepay: 'released',
    },
    {
      name: '仮押さえの期限切れ',
      isUnpaid: true,
      moves: [{ action: 'cancel', by: 'store' }],
      status: 'cancelled',
      card: 'failed',
      prepay: 'failed',
    },
    {
      name: '無料の間の取消（客）',
      moves: [early],
      status: 'cancelled',
      card: 'released',
      prepay: 'refunded',
    },
    {
      name: '期限後の取消（客）',
      moves: [{ hour: 12, action: 'cancel', by: 'guest' }],
      status: 'cancelled',
      card: 'fee_pending',
      prepay: 'partially_refunded',
    },
    {
      name: '期限後の取消（店舗の都合）',
      moves: [{ hour: 12, action: 'cancel', by: 'store' }],
      status: 'cancelled',
      card: 'released',
      prepay: 'refunded',
    },
    {
      name: '着席',
      moves: [seat],
      status: 'seated',
      card: 'card_saved',
      prepay: 'captured',
    },
    {
      name: '会計',
      moves: [seat, pay],
      status: 'paid',
      card: 'card_saved',
      prepay: 'captured',
    },
    {
      name: '退店の直後',
      moves: [seat, pay, leave],
      status: 'left',
      card: 'card_saved',
      prepay: 'captured',
    },
    {
      name: '無断キャンセル',
      moves: [noShow],
      status: 'no_show',
      card: 'fee_pending',
      prepay: 'captured',
    },
    {
      name: '無断キャンセルの取り消し',
      moves: [noShow, { hour: 18.8, action: 'undo_no_show' }],
      status: 'confirmed',
      card: 'card_saved',
      prepay: 'captured',
    },
    {
      name: '取消を戻す（カードは登録し直し）',
      moves: [early, { action: 'restore' }],
      status: 'confirmed',
      card: 'pending',
      prepay: 'pending',
    },
    {
      name: '誤登録の削除',
      moves: [{ action: 'delete' }],
      status: 'deleted',
      card: 'released',
      // お金を受け取っている予約は消せない
      prepay: 'payment_open',
    },
  ];
  const KINDS = ['card', 'prepay'] as const;
  const shops = new Map<string, Shop>();
  beforeAll(async () => {
    for (const kind of KINDS) {
      for (const mode of ['direct', 'request']) {
        const shop = await openShop(
          kind === 'card' ? {} : { name: '前払い', kind: 'prepay' },
          20,
        );
        if (mode === 'request') {
          await api.db.store_settings.update({
            where: { store_id: shop.storeId },
            data: { web_confirm_mode: 'request' },
          });
        }
        shops.set(`${kind}:${mode}`, shop);
      }
    }
  }, 60_000);

  const cells = TABLE.flatMap((row) =>
    KINDS.map((kind) => [row.name, kind, row] as const),
  );
  it.each(cells)('%s（%s）', async (_name, kind, row) => {
    const shop = shops.get(`${kind}:${row.isRequest ? 'request' : 'direct'}`)!;
    const booking = row.isUnpaid ? await hold(shop) : await book(shop);
    if (row.isUnpaid) {
      await booking.call('post', payPath(booking.token, '/session'), {
        isAgreed: true,
      });
    }
    await drain();
    const expected = row[kind];
    const before = await reservation(booking.id);
    for (const { hour, action, by } of row.moves ?? []) {
      if (hour !== undefined) {
        travelTo(shop.at(Math.floor(hour), Math.round((hour % 1) * 60)));
      }
      const command = {
        type: 'reservation.action' as const,
        id: booking.id,
        action,
        ...(by ? { cancelledBy: by } : {}),
      };
      if (expected === 'payment_open') {
        const refused = await api.get(LedgerWriter).write({
          storeId: shop.storeId,
          serviceDate: DATE,
          mutationId: randomUUID(),
          command,
          channel: 'staff',
          actor: { kind: 'guest', userId: null },
        });
        expect(refused).toMatchObject({ code: 'payment_open' });
        expect(await reservation(booking.id)).toMatchObject({
          status: before.status,
          payment_status: before.payment_status,
        });
        return;
      }
      await write(shop, command);
      await drain();
    }
    expect(await reservation(booking.id)).toMatchObject({
      status: row.status,
      payment_status: expected,
    });
    // 表のどの行でも、受け取った額より多く返さない・人が決めるまで請求しない
    const payments = await rows(booking.id);
    for (const payment of payments) {
      expect(Number(payment.refunded_minor)).toBeLessThanOrEqual(
        Number(payment.captured_minor),
      );
    }
    expect(await feeOf(booking.id)).toBeUndefined();
    // もう一度合わせても、何も変わらない
    await run(() => api.get(Settlement).settle(booking.id));
    expect(await reservation(booking.id)).toMatchObject({
      payment_status: expected,
    });
    expect(await rows(booking.id)).toHaveLength(payments.length);
  });

  it('請求が済んだキャンセル料は、全額を返してからでないと無断キャンセルを取り消せない', async () => {
    const shop = shops.get('card:direct')!;
    const booking = await book(shop);
    travelTo(shop.at(18, 40));
    await act(shop, booking.id, 'no_show');
    await drain();
    jest.restoreAllMocks();
    const charged = await shop.manager.call('post', feePath(shop, booking.id), {
      action: 'charge',
      amountMinor: 2000,
    });
    expect(charged.status).toBe(200);
    expect(await reservation(booking.id)).toMatchObject({
      payment_status: 'fee_paid',
    });
    travelTo(shop.at(18, 50));
    const undo = () =>
      api.get(LedgerWriter).write({
        storeId: shop.storeId,
        serviceDate: DATE,
        mutationId: randomUUID(),
        command: {
          type: 'reservation.action',
          id: booking.id,
          action: 'undo_no_show',
        },
        channel: 'staff',
        actor: { kind: 'guest', userId: null },
      });
    expect(await undo()).toMatchObject({ code: 'payment_settled' });
    jest.restoreAllMocks();
    const fee = await feeOf(booking.id);
    const refunded = await shop.manager.call(
      'post',
      shop.path(`/payments/${fee.id}/refunds`),
      {
        id: randomUUID(),
        amountMinor: Number(fee.captured_minor),
        reason: 'adjustment',
      },
    );
    expect(refunded.status).toBe(200);
    travelTo(shop.at(18, 55));
    expect(await undo()).toMatchObject({ code: 'ok' });
  });
});

// #2363 2 つの処理が重なる順序と、途中で止まる所を固定する
describe('処理が重なったとき・途中で止まったとき', () => {
  const deferred = () => {
    let open!: () => void;
    const opened = new Promise<void>((resolve) => (open = resolve));
    return { open, opened };
  };
  type Calls = 'chargeSaved' | 'createPayment' | 'refund';
  type Reads = 'retrieveDispute' | 'retrieveAccount' | 'setPayoutSchedule';
  /** 決済会社は 1 回目の頼みを処理したが、返事だけがまだ届かない */
  function holdReply<T = { id: string }>(method: Calls | Reads) {
    const { fake } = api.get(PaymentGateways);
    const original = fake[method] as (...input: unknown[]) => Promise<T>;
    const [arrival, release] = [deferred(), deferred()];
    let reply: T;
    const calls = jest.spyOn(fake, method) as unknown as jest.SpyInstance<
      Promise<T>,
      unknown[]
    >;
    calls.mockImplementationOnce(async (...input) => {
      reply = await original(...input);
      arrival.open();
      await release.opened;
      return reply;
    });
    const reached = async () => {
      await arrival.opened;
      return reply;
    };
    return { reached, release: release.open, calls };
  }
  /** この予約についての連絡の登録を、1 回だけ失敗させる（登録の直前で止まったのと同じ） */
  function refuseOnce(
    method: 'askToPay' | 'askForCard' | 'feeCharged' | 'askStore',
    reservationId: string,
  ) {
    const notices = api.get(PaymentNotices);
    const original = (
      notices[method] as (...input: unknown[]) => Promise<never>
    ).bind(notices) as (...input: unknown[]) => Promise<never>;
    let count = 0;
    const calls = jest.spyOn(notices, method) as unknown as jest.SpyInstance<
      Promise<unknown>,
      unknown[]
    >;
    calls.mockImplementation((...input) => {
      const isOurs = input.some(
        (item) =>
          (item as { reservationId?: string } | null)?.reservationId ===
          reservationId,
      );
      if (!isOurs || count > 0) return original(...input);
      count += 1;
      return Promise.reject(new Error('test'));
    });
    return () => count;
  }
  /** この支払いについて、客へ送るために登録した連絡 */
  const noticesOf = async (paymentId: string) =>
    (
      await api.db.outbox.findMany({
        where: {
          topic: { in: ['message.payment_request', 'message.fee_charged'] },
          payload: { path: ['paymentId'], equals: paymentId },
        },
        orderBy: { id: 'asc' },
      })
    ).map((row) => row.topic.replace('message.', ''));
  const noShow = async (store: Shop, id: string) => {
    travelTo(store.at(19));
    await act(store, id, 'no_show');
    await drain();
    jest.restoreAllMocks();
  };
  const charge = (store: Shop, id: string) =>
    store.manager.call<ReservationPaymentDetail>('post', feePath(store, id), {
      action: 'charge',
      amountMinor: 2000,
    });
  const waive = (store: Shop, id: string) =>
    store.manager.call<ReservationPaymentDetail>('post', feePath(store, id), {
      action: 'waive',
    });
  /** 見回りが、止まった呼び出しを拾う時刻 */
  const tickLater = async () => {
    travelTo(Date.now() + 6 * MINUTE);
    await api.get(PaymentJobs).tick();
    jest.restoreAllMocks();
  };
  /** 見回りを、いまからの各時刻に 1 回ずつ動かす */
  const patrol = (...hours: number[]) => patrolFrom(Date.now(), ...hours);
  const patrolFrom = async (start: number, ...hours: number[]) => {
    for (const hour of hours) {
      travelTo(start + hour * HOUR);
      await api.get(PaymentJobs).tick();
      await api.get(PaymentJobs).hourly();
    }
    jest.restoreAllMocks();
  };
  /** 決済会社の «支払いをやめる» だけが、つながらない */
  const cutCancel = () =>
    jest
      .spyOn(api.get(PaymentGateways).fake, 'cancel')
      .mockRejectedValue(new GatewayUnavailableError('test'));
  /** 決済会社の «支払いをやめる» の返事より先に、取り消しの通知が届く */
  const noticeBeforeCancel = (store: Shop) => {
    const { fake } = api.get(PaymentGateways);
    const original = fake.cancel.bind(fake) as typeof fake.cancel;
    jest.spyOn(fake, 'cancel').mockImplementationOnce(async (ref) => {
      const intent = await original(ref);
      const now = Date.now();
      // 署名の時刻は本物の時計で見る
      jest.spyOn(Date, 'now').mockRestore();
      const event = eventOf(store, 'payment_intent.canceled', { id: ref.id });
      const reply = notify('connect', event);
      travelTo(now);
      expect(await reply).toMatchObject({ status: 200 });
      return intent;
    });
  };
  const feesOf = async (id: string) =>
    (await rows(id))
      .filter((row) => row.purpose === 'cancellation_fee')
      .map((row) => row.status);
  /** 決済会社の側の、いまの姿 */
  const intentOf = (store: Shop, row: { provider_payment_id: string | null }) =>
    api.get(PaymentGateways).fake.retrieve({
      accountId: store.accountId,
      kind: 'payment',
      id: row.provider_payment_id!,
    });
  /** この支払いについて、まだ終わっていない «頼むこと» の控え */
  const waitingOperations = async (paymentId: string) => {
    // 予約が変わると、続きが後ろでも動く。返金を書いてから控えを終えるまでの間に読まない
    await drain();
    const waiting = await api.db.operations.findMany({
      where: { payment_id: paymentId, status: { in: ['queued', 'sent'] } },
    });
    return waiting.map((row) => row.kind);
  };

  let shop: Shop;
  beforeAll(async () => {
    shop = await openShop({}, 20);
  }, 120_000);

  describe('1. キャンセル料の免除', () => {
    it('請求の返事を待つ間は免除を受け付けず、断られた後の免除で、客のリンクを止める', async () => {
      const booking = await book(shop, 'charge_declined');
      await noShow(shop, booking.id);
      const held = holdReply('chargeSaved');
      const charging = charge(shop, booking.id);
      await held.reached();
      const early = await waive(shop, booking.id);
      held.release();
      const charged = await charging;
      expect(early).toMatchObject({
        status: 409,
        code: 'PAYMENT_IN_PROGRESS',
      });
      expect(charged.data).toMatchObject({
        paymentStatus: 'fee_pending',
        feePayment: { status: 'requires_action' },
      });
      expect((await waive(shop, booking.id)).data).toMatchObject({
        paymentStatus: 'waived',
        actions: { link: null },
      });
      const fee = await feeOf(booking.id);
      expect(fee).toMatchObject({ status: 'cancelled' });
      expect(await noticesOf(fee.id)).toEqual(['payment_request']);
    });

    it('請求が成立していたら、免除せずに記録し、返金できるようにする', async () => {
      const booking = await book(shop);
      await noShow(shop, booking.id);
      const held = holdReply('chargeSaved');
      const charging = charge(shop, booking.id);
      await held.reached();
      const early = await waive(shop, booking.id);
      held.release();
      const charged = await charging;
      expect(early).toMatchObject({
        status: 409,
        code: 'PAYMENT_IN_PROGRESS',
      });
      expect(charged.data).toMatchObject({
        paymentStatus: 'fee_paid',
        feePayment: { status: 'succeeded', capturedMinor: 2000 },
        actions: { waive: false, refund: { maxMinor: 2000 } },
      });
    });

    it('請求を送る前に免除が確定したら、請求を送らない', async () => {
      const booking = await book(shop, 'charge_declined');
      await noShow(shop, booking.id);
      const settlement = api.get(Settlement);
      const original = settlement.chargeFee.bind(
        settlement,
      ) as Settlement['chargeFee'];
      const calls = jest.spyOn(api.get(PaymentGateways).fake, 'chargeSaved');
      jest
        .spyOn(settlement, 'chargeFee')
        .mockImplementationOnce(async (...input) => {
          expect(await waive(shop, booking.id)).toMatchObject({ status: 200 });
          return original(...input);
        });
      const charged = await charge(shop, booking.id);
      expect(charged.data).toMatchObject({
        paymentStatus: 'waived',
        feePayment: { status: 'cancelled' },
        actions: { link: null },
      });
      expect(calls).not.toHaveBeenCalled();
      expect(await noticesOf((await feeOf(booking.id)).id)).toEqual([]);
    });

    it('免除の前に決めた自動の請求が、免除の後に始まっても、請求しない', async () => {
      const auto = await openShop({ autoChargeAfterHours: 24 });
      const booking = await book(auto);
      await noShow(auto, booking.id);
      const settlement = api.get(Settlement);
      const { fake } = api.get(PaymentGateways);
      const original = settlement.createFee.bind(
        settlement,
      ) as Settlement['createFee'];
      jest
        .spyOn(settlement, 'createFee')
        .mockImplementationOnce(async (...input) => {
          const now = Date.now();
          jest.spyOn(Date, 'now').mockRestore();
          // 免除の後の «カードを外す» だけが、相手につながらない
          jest
            .spyOn(fake, 'detachCard')
            .mockRejectedValueOnce(new GatewayUnavailableError('test'));
          expect(await waive(auto, booking.id)).toMatchObject({ status: 200 });
          travelTo(now);
          return original(...input);
        });
      travelTo(auto.at(18) + 25 * HOUR);
      await run(() => settlement.settle(booking.id));
      jest.restoreAllMocks();
      expect(
        (await rows(booking.id))
          .filter((row) => row.purpose === 'cancellation_fee')
          .map((row) => row.status),
      ).toEqual(['cancelled']);
      expect(await reservation(booking.id)).toMatchObject({
        payment_status: 'waived',
      });
    });

    it('客がリンクを開いている間に免除したら、カードの入力欄を渡さない', async () => {
      const booking = await book(shop);
      await noShow(shop, booking.id);
      jest
        .spyOn(api.get(PaymentGateways).fake, 'createCharge')
        .mockRejectedValueOnce(new GatewayRejectedError('test'));
      const asked = await charge(shop, booking.id);
      const token = asked.data.actions.link!.url.split('/').at(-1)!;
      const held = holdReply('createPayment');
      const opening = guestCall()('post', payPath(token, '/session'), {
        isAgreed: true,
      });
      const intent = await held.reached();
      expect(await waive(shop, booking.id)).toMatchObject({ status: 200 });
      held.release();
      expect(await opening).toMatchObject({
        status: 409,
        code: 'PAYMENT_STATE_CHANGED',
      });
      const ref = { accountId: shop.accountId, kind: 'payment' as const };
      expect(
        await api.get(PaymentGateways).fake.retrieve({ ...ref, id: intent.id }),
      ).toMatchObject({ state: 'cancelled' });
      expect(await feeOf(booking.id)).toMatchObject({ status: 'cancelled' });
    });

    it.each([
      ['成立したら記録する', 'success', 'succeeded', 2000, ['fee_charged']],
      ['断られたら客に頼まない', 'charge_declined', 'cancelled', 0, []],
    ] as const)(
      '請求の返事を待つ間に無断キャンセルを取り消しても、%s',
      async (_name, card, status, captured, notices) => {
        const booking = await book(shop, card);
        await noShow(shop, booking.id);
        const held = holdReply('chargeSaved');
        const charging = charge(shop, booking.id);
        await held.reached();
        await act(shop, booking.id, 'undo_no_show');
        await drain();
        held.release();
        await charging;
        const fee = await feeOf(booking.id);
        expect(fee).toMatchObject({ status });
        expect(Number(fee.captured_minor)).toBe(captured);
        expect(await noticesOf(fee.id)).toEqual(notices);
      },
    );

    it.each(['決済会社につながらない', '処理が止まる'])(
      '請求の返事を待つ間に取り消し、片付けのときに%sと、もう一度無断キャンセルにした後に、店がもう一度決められる',
      async (trouble) => {
        const booking = await book(shop, 'charge_declined');
        await noShow(shop, booking.id);
        const held = holdReply('chargeSaved');
        const charging = charge(shop, booking.id);
        await held.reached();
        await act(shop, booking.id, 'undo_no_show');
        await drain();
        const broken =
          trouble === '処理が止まる'
            ? jest
                .spyOn(api.get(Settlement), 'settle')
                .mockRejectedValue(new Error('stopped'))
            : cutCancel();
        held.release();
        await charging;
        expect(broken).toHaveBeenCalled();
        jest.restoreAllMocks();
        const first = await feeOf(booking.id);

        const calls = [
          jest.spyOn(api.get(PaymentGateways).fake, 'createCharge'),
          jest.spyOn(api.get(PaymentGateways).fake, 'chargeSaved'),
        ];
        travelTo(shop.at(19));
        await act(shop, booking.id, 'no_show');
        await drain();
        // 取り消す前の請求を、店が押さないまま送り直さない
        for (const call of calls) expect(call).not.toHaveBeenCalled();
        jest.restoreAllMocks();
        expect(await feesOf(booking.id)).toEqual(['cancelled']);
        expect(await intentOf(shop, first)).toMatchObject({
          state: 'cancelled',
        });
        expect((await charge(shop, booking.id)).data).toMatchObject({
          paymentStatus: 'fee_pending',
          feePayment: { status: 'requires_action' },
        });
        expect(await feesOf(booking.id)).toEqual([
          'cancelled',
          'requires_action',
        ]);
      },
    );

    it('送る予定の無くなった請求は、無断キャンセルに戻した後でも、次の見回りで終わる', async () => {
      const booking = await book(shop, 'charge_declined');
      await noShow(shop, booking.id);
      const held = holdReply('chargeSaved');
      const charging = charge(shop, booking.id);
      await held.reached();
      await act(shop, booking.id, 'undo_no_show');
      await drain();
      cutCancel();
      held.release();
      await charging;
      travelTo(shop.at(19));
      await act(shop, booking.id, 'no_show');
      await drain();
      jest.restoreAllMocks();
      await patrol(1);
      expect(await feesOf(booking.id)).toEqual(['cancelled']);
      expect(await charge(shop, booking.id)).toMatchObject({ status: 200 });
    });

    it('リンクを止められないまま店舗都合でキャンセルしたら、カードより先に請求を終わらせる', async () => {
      const booking = await book(shop, 'charge_declined');
      await noShow(shop, booking.id);
      const asked = await charge(shop, booking.id);
      const token = asked.data.actions.link!.url.split('/').at(-1)!;
      cutCancel();
      await act(shop, booking.id, 'undo_no_show');
      await drain();
      jest.restoreAllMocks();
      expect(await feesOf(booking.id)).toEqual(['requires_action']);
      await act(shop, booking.id, 'cancel', { cancelledBy: 'store' });
      await drain();
      const page = await guestCall()<GuestPayPage>('get', payPath(token));
      expect(page.data).toMatchObject({ state: 'closed' });
      const fee = await feeOf(booking.id);
      expect(fee).toMatchObject({ status: 'cancelled' });
      expect(await intentOf(shop, fee)).toMatchObject({ state: 'cancelled' });
      expect(await mainOf(booking.id)).toMatchObject({ status: 'released' });
      expect(await reservation(booking.id)).toMatchObject({
        payment_status: 'released',
      });
      expect(await noticesOf(fee.id)).toEqual(['payment_request']);
    });

    it('請求の返事を待つ間に店舗都合でキャンセルしても、断りの返事の後に請求が終わる', async () => {
      const booking = await book(shop, 'charge_declined');
      await noShow(shop, booking.id);
      const held = holdReply('chargeSaved');
      const charging = charge(shop, booking.id);
      await held.reached();
      await act(shop, booking.id, 'undo_no_show');
      await drain();
      await act(shop, booking.id, 'cancel', { cancelledBy: 'store' });
      await drain();
      held.release();
      expect((await charging).data).toMatchObject({
        paymentStatus: 'released',
        actions: { charge: null, waive: false, refund: null, link: null },
      });
      const fee = await feeOf(booking.id);
      expect(fee).toMatchObject({ status: 'cancelled' });
      expect(await intentOf(shop, fee)).toMatchObject({ state: 'cancelled' });
      expect(await mainOf(booking.id)).toMatchObject({ status: 'released' });
      expect(await noticesOf(fee.id)).toEqual([]);
    });

    it('請求の返事を待つ間に取り消され、返事を書いた直後に処理が止まっても、予約に請求済みと示す', async () => {
      const booking = await book(shop);
      await noShow(shop, booking.id);
      const { fake } = api.get(PaymentGateways);
      const original = fake.chargeSaved.bind(fake) as typeof fake.chargeSaved;
      jest.spyOn(fake, 'chargeSaved').mockImplementationOnce(async (input) => {
        const intent = await original(input);
        await act(shop, booking.id, 'undo_no_show');
        await drain();
        jest
          .spyOn(api.get(Settlement), 'settle')
          .mockRejectedValue(new Error('stopped'));
        return intent;
      });
      await charge(shop, booking.id);
      jest.restoreAllMocks();
      expect(await feeOf(booking.id)).toMatchObject({ status: 'succeeded' });
      expect(await reservation(booking.id)).toMatchObject({
        status: 'confirmed',
        payment_status: 'fee_paid',
      });
    });

    it('免除で決済会社の側をやめた直後に、取り消しの通知が先に届いても、免除できる', async () => {
      const booking = await book(shop, 'charge_declined');
      await noShow(shop, booking.id);
      await charge(shop, booking.id);
      noticeBeforeCancel(shop);
      const waived = await waive(shop, booking.id);
      jest.restoreAllMocks();
      expect(waived).toMatchObject({
        status: 200,
        data: { paymentStatus: 'waived', actions: { link: null } },
      });
      expect(await waive(shop, booking.id)).toMatchObject({ status: 409 });
    });

    it('免除で決済会社の側をやめる間に見回りの時刻が来ても、試し直さずに免除する', async () => {
      const booking = await book(shop, 'insufficient_funds');
      await noShow(shop, booking.id);
      await charge(shop, booking.id);
      const fee = await feeOf(booking.id);
      // 試し直す時刻を過ぎているが、見回りはまだ来ていない
      await api.db.operations.updateMany({
        where: { payment_id: fee.id, kind: 'charge_fee' },
        data: { next_attempt_at: new Date(Date.now() - MINUTE) },
      });
      const { fake } = api.get(PaymentGateways);
      const original = fake.cancel.bind(fake) as typeof fake.cancel;
      const retries = jest.spyOn(fake, 'chargeSaved');
      jest.spyOn(fake, 'cancel').mockImplementationOnce(async (ref) => {
        await api.get(PaymentJobs).tick();
        return original(ref);
      });
      expect(await waive(shop, booking.id)).toMatchObject({
        status: 200,
        data: { paymentStatus: 'waived' },
      });
      expect(retries).not.toHaveBeenCalled();
      expect(await feesOf(booking.id)).toEqual(['cancelled']);
      expect(await noticesOf(fee.id)).toEqual([]);
      expect(await waitingOperations(fee.id)).toEqual([]);
    });

    it('試し直しの直前に、決済会社の側で支払いが取り消されたら、客に支払いを頼まない', async () => {
      const booking = await book(shop, 'insufficient_funds');
      await noShow(shop, booking.id);
      await charge(shop, booking.id);
      const fee = await feeOf(booking.id);
      const { fake } = api.get(PaymentGateways);
      const original = fake.chargeSaved.bind(fake) as typeof fake.chargeSaved;
      // 見回りが «いまの姿» を読んだ後・試し直しが届く前に、免除の取り消しが終わる
      const retries = jest
        .spyOn(fake, 'chargeSaved')
        .mockImplementationOnce(async (input) => {
          await fake.cancel(input);
          return original(input);
        });
      travelTo(Date.now() + 25 * HOUR);
      await api.get(PaymentJobs).tick();
      expect(retries).toHaveBeenCalledTimes(1);
      jest.restoreAllMocks();
      await drain();
      expect(await noticesOf(fee.id)).toEqual([]);
      expect(await feeOf(booking.id)).toMatchObject({ status: 'cancelled' });
      expect(await waitingOperations(fee.id)).toEqual([]);
      const page = await guestCall()<GuestPayPage>(
        'get',
        payPath(payLinkToken(fee.id)),
      );
      expect(page.data).toMatchObject({ state: 'closed' });
      expect((await waive(shop, booking.id)).data).toMatchObject({
        paymentStatus: 'waived',
      });
    });

    describe('自動で請求する店', () => {
      async function charged() {
        const auto = await openShop({ autoChargeAfterHours: 24 });
        const booking = await book(auto, 'charge_declined');
        await noShow(auto, booking.id);
        // 来店の時刻から 1 日たった。免除は本物の時計で押すので、予約の側を動かす
        await api.db.reservations.update({
          where: { id: booking.id },
          data: { start_at: new Date(Date.now() - 25 * HOUR) },
        });
        const before = await api.get(PaymentsStore).load(booking.id);
        await api.get(PaymentJobs).hourly();
        expect(await feesOf(booking.id)).toEqual(['requires_action']);
        return { auto, booking, before };
      }

      it('免除の途中で取り消しの通知が先に届いても、新しい請求を始めない', async () => {
        const { auto, booking } = await charged();
        const charges = jest.spyOn(
          api.get(PaymentGateways).fake,
          'chargeSaved',
        );
        noticeBeforeCancel(auto);
        const waived = await waive(auto, booking.id);
        expect(waived).toMatchObject({
          status: 200,
          data: { paymentStatus: 'waived', actions: { link: null } },
        });
        expect(charges).not.toHaveBeenCalled();
      });

      it('請求の前に読んだ予約で自動の請求を始めかけても、免除の途中なら始めない', async () => {
        const { auto, booking, before } = await charged();
        const fee = await feeOf(booking.id);
        const ref = { kind: 'payment' as const, id: fee.provider_payment_id! };
        const { fake } = api.get(PaymentGateways);
        await fake.cancel({ accountId: auto.accountId, ...ref });
        await run(() => api.get(Settlement).sync(fee.id));
        const loads = jest
          .spyOn(api.get(PaymentsStore), 'load')
          .mockResolvedValueOnce(before);
        await run(() => api.get(Settlement).settle(booking.id));
        expect(loads.mock.calls.length).toBeGreaterThan(1);
        expect(await feesOf(booking.id)).toEqual(['cancelled']);
      });

      it('取り消しの通知が先に届いても、もう一度無断キャンセルにしたら、決まりどおりに自動で請求する', async () => {
        const { auto, booking } = await charged();
        noticeBeforeCancel(auto);
        await act(auto, booking.id, 'undo_no_show');
        await drain();
        jest.restoreAllMocks();
        expect(await feesOf(booking.id)).toEqual(['cancelled']);
        await act(auto, booking.id, 'no_show');
        await drain();
        await api.get(PaymentJobs).hourly();
        expect(await feesOf(booking.id)).toEqual([
          'cancelled',
          'requires_action',
        ]);
      });
    });

    it('請求できなかった後に店舗都合でキャンセルしたら、«決めること» に残さない', async () => {
      const booking = await book(shop, 'charge_declined');
      await noShow(shop, booking.id);
      await charge(shop, booking.id);
      await patrol(15 * 24);
      expect(await reservation(booking.id)).toMatchObject({
        payment_status: 'fee_failed',
      });
      await act(shop, booking.id, 'undo_no_show');
      await drain();
      await act(shop, booking.id, 'cancel', { cancelledBy: 'store' });
      await drain();
      expect(await reservation(booking.id)).toMatchObject({
        payment_status: 'released',
      });
      const todo = await shop.manager.call<PaymentList>(
        'get',
        shop.path('/reservation-payments?view=todo'),
      );
      expect(todo.data.items.map((item) => item.reservationId)).not.toContain(
        booking.id,
      );
    });

    it.each([
      ['免除', waive],
      ['請求', charge],
    ])(
      '%sを押した後・書く前に、ほかの人が無断キャンセルを取り消したら、何も残さない',
      async (_name, press) => {
        const booking = await book(shop);
        await noShow(shop, booking.id);
        const settlement = api.get(Settlement);
        const original = settlement.createFee.bind(
          settlement,
        ) as Settlement['createFee'];
        jest
          .spyOn(settlement, 'createFee')
          .mockImplementationOnce(async (...input) => {
            await act(shop, booking.id, 'undo_no_show');
            await drain();
            return original(...input);
          });
        expect(await press(shop, booking.id)).toMatchObject({ status: 409 });
        expect(await feesOf(booking.id)).toEqual([]);
        // もう一度無断キャンセルになれば、店が改めて決められる
        await noShow(shop, booking.id);
        expect((await charge(shop, booking.id)).data).toMatchObject({
          paymentStatus: 'fee_paid',
        });
      },
    );

    it.each([
      ['免除しなければ、アプリへ 1 回だけ送る', false, ['payment_request']],
      ['配信の前に免除したら、アプリへ送らない', true, []],
    ] as const)('支払いの依頼は、%s', async (_name, isWaived, sent) => {
      const booking = await book(shop, 'charge_declined');
      const userId = randomUUID();
      await api.db.users.create({
        data: {
          id: userId,
          username: `u_${userId.slice(0, 8)}`,
          preferred_locale: 'ja-JP',
        },
      });
      await api.db.reservations.update({
        where: { id: booking.id },
        data: { created_by_kind: 'guest', created_by_id: userId },
      });
      // 来店の前の取り消し。過ぎた予約のお知らせは、もともと送らない
      travelTo(shop.at(12));
      await act(shop, booking.id, 'cancel', { cancelledBy: 'guest' });
      await drain();
      jest.restoreAllMocks();
      const push = jest
        .spyOn(NotificationsService.prototype, 'sendPushNotification')
        .mockResolvedValue();
      // 配信が遅れている
      const kick = jest
        .spyOn(api.get(OutboxDispatcher), 'kick')
        .mockImplementation(() => undefined);
      await shop.manager.call('post', feePath(shop, booking.id), {
        action: 'charge',
        amountMinor: 1000,
      });
      const fee = await feeOf(booking.id);
      expect(await noticesOf(fee.id)).toEqual(['payment_request']);
      if (isWaived) {
        expect(await waive(shop, booking.id)).toMatchObject({ status: 200 });
      }
      kick.mockRestore();
      for (let count = 0; count < 4; count++) await drain();
      const notices = await api.db.notifications.findMany({
        where: { target_id: booking.id, action_type: 'payment_request' },
      });
      expect(notices.map((row) => row.action_type)).toEqual(sent);
      const pushed = push.mock.calls.map(
        ([, message]) => (message.data as { kind: string }).kind,
      );
      expect(pushed.filter((kind) => kind === 'payment_request')).toEqual(sent);
    });

    it('リンクの期限切れを処理する間に免除したら、免除のまま残す', async () => {
      const booking = await book(shop, 'charge_declined');
      await noShow(shop, booking.id);
      await charge(shop, booking.id);
      const payments = api.get(PaymentsStore);
      const original = payments.load.bind(payments) as PaymentsStore['load'];
      const later = Date.now() + 15 * DAY;
      jest.spyOn(payments, 'load').mockImplementationOnce(async (...input) => {
        const money = await original(...input);
        jest.spyOn(Date, 'now').mockRestore();
        expect(await waive(shop, booking.id)).toMatchObject({ status: 200 });
        travelTo(later);
        return money;
      });
      travelTo(later);
      await run(() => api.get(Settlement).settle(booking.id));
      jest.restoreAllMocks();
      expect(await feeOf(booking.id)).toMatchObject({
        status: 'cancelled',
        failure_code: 'waived',
      });
      expect(await reservation(booking.id)).toMatchObject({
        payment_status: 'waived',
      });
      expect(await openInbox(booking.id)).toEqual([]);
    });

    it.each(['見回り', '後から届いた通知'])(
      '請求の返事が届かないまま予約を戻しても、%sで、成立した請求を 1 回だけ記録する',
      async (first) => {
        const booking = await book(shop);
        await noShow(shop, booking.id);
        const { fake } = api.get(PaymentGateways);
        const original = fake.chargeSaved.bind(fake) as typeof fake.chargeSaved;
        let intentId = '';
        jest
          .spyOn(fake, 'chargeSaved')
          .mockImplementationOnce(async (input) => {
            intentId = (await original(input)).id;
            throw new GatewayUnavailableError('test');
          });
        await charge(shop, booking.id);
        jest.restoreAllMocks();
        await act(shop, booking.id, 'undo_no_show');
        await drain();
        // 通ったかどうか分からない間は、取りやめたことにしない
        expect(await feeOf(booking.id)).toMatchObject({ status: 'pending' });
        const look = [
          () => patrol(1),
          () =>
            notify(
              'connect',
              eventOf(shop, 'payment_intent.succeeded', { id: intentId }),
            ),
        ];
        if (first !== '見回り') look.reverse();
        for (const learn of look) {
          await learn();
          const fee = await feeOf(booking.id);
          expect(fee).toMatchObject({ status: 'succeeded' });
          expect(Number(fee.captured_minor)).toBe(2000);
          expect(await noticesOf(fee.id)).toEqual(['fee_charged']);
        }
        expect(await reservation(booking.id)).toMatchObject({
          payment_status: 'fee_paid',
        });
      },
    );
  });

  describe('2. 客と店舗への連絡', () => {
    it('成立の通知が、請求の返事より先に届いても、完了の連絡を 1 回だけ登録する', async () => {
      const booking = await book(shop);
      await noShow(shop, booking.id);
      const held = holdReply('chargeSaved');
      const charging = charge(shop, booking.id);
      const { id } = await held.reached();
      const event = eventOf(shop, 'payment_intent.succeeded', { id });
      await notify('connect', event);
      await notify('connect', { ...event, id: `evt_${randomUUID()}` });
      held.release();
      expect((await charging).data).toMatchObject({
        paymentStatus: 'fee_paid',
      });
      const fee = await feeOf(booking.id);
      expect(await noticesOf(fee.id)).toEqual(['fee_charged']);
    });

    it.each([
      ['完了の連絡', 'success', 'feeCharged', 'fee_charged', 'succeeded'],
      [
        '支払いの依頼',
        'charge_declined',
        'askToPay',
        'payment_request',
        'requires_action',
      ],
    ] as const)(
      '%sの登録が 1 回失敗しても、やり直しの後に 1 回だけ登録する',
      async (_name, card, method, notice, status) => {
        const booking = await book(shop, card);
        await noShow(shop, booking.id);
        const attempts = jest.spyOn(
          api.get(PaymentGateways).fake,
          'chargeSaved',
        );
        const refused = refuseOnce(method, booking.id);
        await charge(shop, booking.id);
        expect(refused()).toBe(1);
        const fee = await feeOf(booking.id);
        expect(await noticesOf(fee.id)).toEqual([]);
        travelTo(Date.now() + 6 * MINUTE);
        await api.get(PaymentJobs).tick();
        await api.get(PaymentJobs).tick();
        // 断られたカードに、もう一度請求しない
        expect(attempts).toHaveBeenCalledTimes(1);
        jest.restoreAllMocks();
        expect(await feeOf(booking.id)).toMatchObject({ status });
        expect(await noticesOf(fee.id)).toEqual([notice]);
      },
    );

    it('請求を受け付けた直後に止まっても、見回りが続きから請求する', async () => {
      const booking = await book(shop);
      await noShow(shop, booking.id);
      jest
        .spyOn(api.get(Settlement), 'chargeFee')
        .mockRejectedValueOnce(new Error('stopped'));
      await charge(shop, booking.id);
      jest.restoreAllMocks();
      expect(await feeOf(booking.id)).toMatchObject({ status: 'pending' });
      await tickLater();
      const fee = await feeOf(booking.id);
      expect(fee).toMatchObject({ status: 'succeeded' });
      expect(await noticesOf(fee.id)).toEqual(['fee_charged']);
    });

    it('戻した予約の客へのカードの登録の依頼も、登録が失敗したら、やり直しの後に 1 回だけ登録する', async () => {
      const booking = await book(shop);
      await act(shop, booking.id, 'cancel', { cancelledBy: 'guest' });
      await drain();
      const refused = refuseOnce('askForCard', booking.id);
      await act(shop, booking.id, 'restore');
      await drain();
      expect(refused()).toBe(1);
      await run(() => api.get(Settlement).settle(booking.id));
      const main = await mainOf(booking.id);
      expect(main).toMatchObject({ status: 'pending' });
      expect(await noticesOf(main.id)).toEqual(['payment_request']);
      expect(await rows(booking.id)).toHaveLength(2);
    });

    it('請求できなかった知らせの登録が 1 回失敗しても、次の見回りで受信箱に置く', async () => {
      const booking = await book(shop, 'charge_declined');
      await noShow(shop, booking.id);
      await charge(shop, booking.id);
      travelTo(Date.now() + 15 * DAY);
      const jobs = api.get(PaymentJobs);
      const refused = refuseOnce('askStore', booking.id);
      await jobs.hourly();
      expect(refused()).toBe(1);
      expect(await openInbox(booking.id)).toEqual([]);
      await jobs.hourly();
      await jobs.hourly();
      expect(await openInbox(booking.id)).toEqual(['fee_failed']);
    });

    it.each(['処理が止まっても', '取り消しの通知が先に届いても'])(
      'リンクの期限切れで決済会社の側をやめた直後に%s、請求できなかったことを残し、受信箱に置く',
      async (trouble) => {
        const booking = await book(shop, 'charge_declined');
        await noShow(shop, booking.id);
        await charge(shop, booking.id);
        const fee = await feeOf(booking.id);
        const { fake } = api.get(PaymentGateways);
        const original = fake.cancel.bind(fake) as typeof fake.cancel;
        if (trouble === '処理が止まっても') {
          jest.spyOn(fake, 'cancel').mockImplementationOnce(async (ref) => {
            await original(ref);
            throw new Error('stopped');
          });
        } else noticeBeforeCancel(shop);
        const later = Date.now() + 15 * DAY;
        travelTo(later);
        await api.get(PaymentJobs).hourly();
        jest.restoreAllMocks();
        travelTo(later + 2 * HOUR);
        await api.get(PaymentJobs).hourly();
        await api.get(PaymentJobs).hourly();
        jest.restoreAllMocks();
        expect(await feeOf(booking.id)).toMatchObject({
          id: fee.id,
          status: 'failed',
        });
        expect(await reservation(booking.id)).toMatchObject({
          payment_status: 'fee_failed',
        });
        expect(await openInbox(booking.id)).toEqual(['fee_failed']);
      },
    );

    it('試し直しを待つ間に、決済会社の側で支払いが取り消されたら、試し直しの予定も終わらせる', async () => {
      const booking = await book(shop, 'insufficient_funds');
      await noShow(shop, booking.id);
      await charge(shop, booking.id);
      const fee = await feeOf(booking.id);
      expect(await waitingOperations(fee.id)).toEqual(['charge_fee']);
      const id = fee.provider_payment_id!;
      await api.get(PaymentGateways).fake.cancel({
        accountId: shop.accountId,
        kind: 'payment',
        id,
      });
      await notify('connect', eventOf(shop, 'payment_intent.canceled', { id }));
      expect(await feeOf(booking.id)).toMatchObject({ status: 'cancelled' });
      expect(await waitingOperations(fee.id)).toEqual([]);
    });

    it('後から断られた返金の知らせの登録が 1 回失敗しても、通知のやり直しで受信箱に置く', async () => {
      const own = await openShop({ name: '前払い', kind: 'prepay' });
      const booking = await book(own);
      const { fake } = api.get(PaymentGateways);
      await fake.setBalanceShort(own.accountId, true);
      await act(own, booking.id, 'cancel', { cancelledBy: 'store' });
      await drain();
      const main = await mainOf(booking.id);
      const id = main.provider_payment_id!;
      const ref = { accountId: own.accountId, kind: 'payment' as const, id };
      await fake.finishRefunds(ref, 'failed');
      const refused = refuseOnce('askStore', booking.id);
      await notify(
        'connect',
        eventOf(own, 'refund.failed', { id: 're_1', payment_intent: id }),
      );
      expect(refused()).toBe(1);
      expect(await openInbox(booking.id)).toEqual([]);
      await tickLater();
      expect(await openInbox(booking.id)).toEqual(['refund_failed']);
    });

    it('先に読んだ処理が、後から置かれた知らせを受信箱から下ろさない', async () => {
      const booking = await book(shop, 'charge_declined');
      await noShow(shop, booking.id);
      await charge(shop, booking.id);
      const settle = () => run(() => api.get(Settlement).settle(booking.id));
      const payments = api.get(PaymentsStore);
      const original = payments.hasFailedRefund.bind(
        payments,
      ) as PaymentsStore['hasFailedRefund'];
      // 読んだ後・下ろす前に、期限が切れて «請求できなかった» が置かれる
      jest
        .spyOn(payments, 'hasFailedRefund')
        .mockImplementationOnce(async (...input) => {
          travelTo(Date.now() + 15 * DAY);
          await settle();
          expect(await openInbox(booking.id)).toEqual(['fee_failed']);
          return original(...input);
        });
      await settle();
      expect(await openInbox(booking.id)).toEqual(['fee_failed']);
    });

    // #2393
    describe('キャンセル料を受け取った予約が、店舗都合のキャンセルになる', () => {
      type Order = (id: string) => Promise<void>;
      const byStore = async (id: string) => {
        await act(shop, id, 'cancel', { cancelledBy: 'store' });
        await drain();
      };
      const undo = async (id: string) => {
        await act(shop, id, 'undo_no_show');
        await drain();
      };
      const ORDERS: Record<string, Order> = {
        '請求の返事を待つ間にキャンセルし、後で成立する': async (id) => {
          const held = holdReply('chargeSaved');
          const charging = charge(shop, id);
          await held.reached();
          await undo(id);
          await byStore(id);
          expect(await openInbox(id)).toEqual([]);
          held.release();
          await charging;
        },
        '請求の返事を待つ間にキャンセルし、成立の通知が先に届く': async (
          id,
        ) => {
          const held = holdReply('chargeSaved');
          const charging = charge(shop, id);
          const intent = await held.reached();
          await undo(id);
          await byStore(id);
          const event = eventOf(shop, 'payment_intent.succeeded', {
            id: intent.id,
          });
          expect(await notify('connect', event)).toMatchObject({ status: 200 });
          held.release();
          await charging;
        },
        '無断キャンセルを取り消した後に成立し、その後にキャンセルする': async (
          id,
        ) => {
          const held = holdReply('chargeSaved');
          const charging = charge(shop, id);
          await held.reached();
          await undo(id);
          held.release();
          await charging;
          expect(await openInbox(id)).toEqual(['refund_decision']);
          await byStore(id);
        },
      };
      const paidAndCancelled = async (order: Order) => {
        const booking = await book(shop);
        await noShow(shop, booking.id);
        await order(booking.id);
        await drain();
        expect(await reservation(booking.id)).toMatchObject({
          status: 'cancelled',
          cancelled_by: 'store',
          payment_status: 'fee_paid',
        });
        return booking;
      };
      const [FIRST] = Object.values(ORDERS);
      const refund = async (id: string, amountMinor: number) => {
        const fee = await feeOf(id);
        const reply = await shop.manager.call(
          'post',
          shop.path(`/payments/${fee.id}/refunds`),
          { id: randomUUID(), amountMinor, reason: 'store_cancelled' },
        );
        expect(reply).toMatchObject({ status: 200 });
      };
      const settleAgain = () => patrol(1, 30);

      it.each(Object.keys(ORDERS))(
        '返金の要否を受信箱で 1 回だけ尋ねる（%s）',
        async (order) => {
          const booking = await paidAndCancelled(ORDERS[order]);
          expect(await openInbox(booking.id)).toEqual(['refund_decision']);
          await settleAgain();
          expect(await openInbox(booking.id)).toEqual(['refund_decision']);
        },
      );

      it.each([
        ['全額', 2000],
        ['一部', 500],
      ])('返金したら閉じる（%s）', async (_, amountMinor) => {
        const booking = await paidAndCancelled(FIRST);
        expect(await openInbox(booking.id)).toEqual(['refund_decision']);
        await refund(booking.id, amountMinor);
        expect(await openInbox(booking.id)).toEqual([]);
        await settleAgain();
        expect(await openInbox(booking.id)).toEqual([]);
      });

      it('返金しないと決めて確認済みにしたら、再び尋ねない', async () => {
        const booking = await paidAndCancelled(FIRST);
        const item = await api.db.inbox_items.findFirstOrThrow({
          where: { reservation_id: booking.id, status: 'open' },
        });
        const reply = await shop.manager.call(
          'post',
          shop.path('/mutations'),
          shop.mutation({ type: 'inbox.resolve', id: item.id }),
        );
        expect(reply).toMatchObject({
          data: { results: [{ outcome: 'applied' }] },
        });
        await settleAgain();
        expect(await openInbox(booking.id)).toEqual([]);
      });

      it('知らせの登録が 1 回失敗しても、次の見回りで受信箱に置く', async () => {
        const booking = await book(shop);
        await noShow(shop, booking.id);
        const count = refuseOnce('askStore', booking.id);
        const held = holdReply('chargeSaved');
        const charging = charge(shop, booking.id);
        await held.reached();
        await undo(booking.id);
        await byStore(booking.id);
        held.release();
        await charging;
        expect(count()).toBe(1);
        jest.restoreAllMocks();
        await patrol(1, 2);
        expect(await reservation(booking.id)).toMatchObject({
          payment_status: 'fee_paid',
        });
        expect(await openInbox(booking.id)).toEqual(['refund_decision']);
      });

      const reinstated = async () => {
        const booking = await book(shop);
        await noShow(shop, booking.id);
        const held = holdReply('chargeSaved');
        const charging = charge(shop, booking.id);
        await held.reached();
        return {
          id: booking.id,
          finish: async () => {
            held.release();
            await charging;
            await drain();
          },
        };
      };
      const resolve = async (id: string) => {
        const item = await api.db.inbox_items.findFirstOrThrow({
          where: { reservation_id: id, status: 'open', kind: 'payment' },
        });
        const command = { type: 'inbox.resolve', id: item.id } as const;
        const reply = await shop.manager.call(
          'post',
          shop.path('/mutations'),
          shop.mutation(command),
        );
        expect(reply).toMatchObject({
          data: { results: [{ outcome: 'applied' }] },
        });
      };

      it('無断キャンセルを取り消した後に成立したら、確定のままでも 1 回だけ尋ね、返金すると閉じる (#2405)', async () => {
        const { id, finish } = await reinstated();
        await undo(id);
        await finish();
        expect(await reservation(id)).toMatchObject({
          status: 'confirmed',
          payment_status: 'fee_paid',
        });
        expect(await openInbox(id)).toEqual(['refund_decision']);
        await settleAgain();
        expect(await openInbox(id)).toEqual(['refund_decision']);
        await refund(id, 2000);
        expect(await openInbox(id)).toEqual([]);
      });

      it('確定のまま返金しないと決めた後に、店舗都合でキャンセルしたら、もう一度尋ねる (#2405)', async () => {
        const { id, finish } = await reinstated();
        await undo(id);
        await finish();
        await resolve(id);
        expect(await openInbox(id)).toEqual([]);
        await settleAgain();
        expect(await openInbox(id)).toEqual([]);
        await byStore(id);
        expect(await openInbox(id)).toEqual(['refund_decision']);
      });

      it('もう一度無断キャンセルにしたら、案内を閉じる (#2405)', async () => {
        const { id, finish } = await reinstated();
        await undo(id);
        await finish();
        travelTo(shop.at(19));
        await act(shop, id, 'no_show');
        await drain();
        expect(await openInbox(id)).toEqual([]);
      });

      it('請求の途中に来店を登録したら、来店の案内だけを表示する (#2405)', async () => {
        const { id, finish } = await reinstated();
        // 無断キャンセルの登録を受け取る前の端末が、来店を登録する
        const { lockNo } = (await shop.readLedger()).reservations[id];
        travelTo(shop.at(19));
        const arrived = await api.get(LedgerWriter).write({
          storeId: shop.storeId,
          serviceDate: DATE,
          mutationId: randomUUID(),
          command: {
            type: 'reservation.action',
            id,
            action: 'seat',
            base: { lockNo: lockNo - 1 },
          },
          channel: 'staff',
          actor: { kind: 'guest', userId: null },
        });
        expect(arrived.code).toBe('fee_after_arrival');
        jest.restoreAllMocks();
        await drain();
        await finish();
        await settleAgain();
        expect(await openInbox(id)).toEqual(['fee_after_arrival']);
        // 案内を確認済みにした後に来店を取り消し、店舗の都合でキャンセルしたら、返金の要否をもう一度尋ねる
        await resolve(id);
        await settleAgain();
        expect(await openInbox(id)).toEqual([]);
        await act(shop, id, 'undo_seat');
        await byStore(id);
        expect(await openInbox(id)).toEqual(['refund_decision']);
        await resolve(id);
        await settleAgain();
        expect(await openInbox(id)).toEqual([]);
      });

      it('お客様の都合のキャンセルで受け取った場合は尋ねない', async () => {
        const booking = await book(shop);
        travelTo(shop.at(12));
        await act(shop, booking.id, 'cancel', { cancelledBy: 'guest' });
        await drain();
        jest.restoreAllMocks();
        const due = (await reservation(booking.id)).payment_status;
        expect(due).toBe('fee_pending');
        const reply = await shop.manager.call(
          'post',
          feePath(shop, booking.id),
          { action: 'charge', amountMinor: 1000 },
        );
        expect(reply).toMatchObject({ status: 200 });
        await settleAgain();
        expect(await openInbox(booking.id)).toEqual([]);
      });
    });

    it('決め忘れを調べている間に免除したら、知らせを置かない', async () => {
      const booking = await book(shop);
      await noShow(shop, booking.id);
      const payments = api.get(PaymentsStore);
      const original = payments.loadMany.bind(
        payments,
      ) as PaymentsStore['loadMany'];
      const later = shop.at(19) + 15 * HOUR;
      let isWaived = false;
      jest.spyOn(payments, 'loadMany').mockImplementation(async (...input) => {
        const found = await original(...input);
        // 1 件だけを読む load は、tx も渡す
        const isBatch = input.length === 1;
        const isOurs = found.some((row) => row.reservationId === booking.id);
        if (isBatch && isOurs && !isWaived) {
          isWaived = true;
          jest.spyOn(Date, 'now').mockRestore();
          expect(await waive(shop, booking.id)).toMatchObject({ status: 200 });
          travelTo(later);
        }
        return found;
      });
      travelTo(later);
      await api.get(PaymentJobs).hourly();
      expect(isWaived).toBe(true);
      expect(await openInbox(booking.id)).toEqual([]);
    });
  });

  describe('3. 支払いの異議申し立て', () => {
    async function disputed() {
      const own = await openShop({ name: '前払い', kind: 'prepay' });
      const booking = await book(own);
      const main = await mainOf(booking.id);
      const { fake } = api.get(PaymentGateways);
      const object = {
        type: 'dispute' as const,
        id: `dp_${randomUUID()}`,
        amountMinor: 2000,
        status: 'needs_response',
        reason: 'fraudulent',
        evidenceDueMs: Date.now() + 7 * DAY,
      };
      const turn = (status: string) =>
        fake.write(object.id, { ...object, status });
      const send = () =>
        notify(
          'connect',
          eventOf(own, 'charge.dispute.updated', {
            id: object.id,
            payment_intent: main.provider_payment_id,
          }),
        );
      const shown = async () => ({
        status: (
          await api.db.disputes.findUnique({
            where: { provider_dispute_id: object.id },
          })
        )?.status,
        isDisputed: (await reservation(booking.id)).is_disputed,
      });
      await turn('needs_response');
      return { own, booking, turn, send, shown };
    }
    const WON = { status: 'won', isDisputed: false };

    it.each([
      ['初めての通知', false],
      ['2 回目からの通知', true],
    ])(
      '古い姿を読んだ処理が遅れて書いても、終了した申し立てを戻さない（%s）',
      async (_name, isKnown) => {
        const { booking, turn, send, shown } = await disputed();
        if (isKnown) await send();
        const held = holdReply('retrieveDispute');
        const slow = send();
        await held.reached();
        await turn('won');
        await send();
        expect(await shown()).toEqual(WON);
        held.release();
        await slow;
        expect(await shown()).toEqual(WON);
        // 決着したら、«回答してください» の知らせも下ろす
        expect(await openInbox(booking.id)).toEqual([]);
      },
    );

    it('終了の通知が届かなくても、1 日 1 回の取得し直しで終わる。未終了の間は、知らせを増やさない', async () => {
      const { own, booking, turn, send, shown } = await disputed();
      await send();
      const item = await api.db.inbox_items.findFirstOrThrow({
        where: { reservation_id: booking.id, kind: 'payment', status: 'open' },
      });
      await write(own, { type: 'inbox.resolve', id: item.id });
      const calls = jest.spyOn(
        api.get(PaymentGateways).fake,
        'retrieveDispute',
      );
      const jobs = api.get(PaymentJobs);
      const start = Date.now();
      travelTo(start + 23 * HOUR);
      await jobs.hourly();
      expect(calls).not.toHaveBeenCalled();
      travelTo(start + 25 * HOUR);
      await jobs.hourly();
      await jobs.hourly();
      expect(calls).toHaveBeenCalledTimes(1);
      expect(await openInbox(booking.id)).toEqual([]);

      await turn('won');
      travelTo(start + 50 * HOUR);
      await jobs.hourly();
      expect(await shown()).toEqual(WON);
      travelTo(start + 80 * HOUR);
      await jobs.hourly();
      expect(calls).toHaveBeenCalledTimes(2);
    });

    it('決着を記録した直後に、支払いの取り直しだけが失敗しても、知らせを受信箱に残さない', async () => {
      const { booking, turn, send, shown } = await disputed();
      await send();
      expect(await openInbox(booking.id)).toEqual(['disputed']);
      await turn('won');
      const reads = jest
        .spyOn(api.get(PaymentGateways).fake, 'retrieve')
        .mockRejectedValueOnce(new GatewayUnavailableError('test'));
      travelTo(Date.now() + 25 * HOUR);
      await api.get(PaymentJobs).hourly();
      expect(reads).toHaveBeenCalled();
      expect(await shown()).toEqual(WON);
      expect(await openInbox(booking.id)).toEqual([]);
    });

    it.each([
      ['通知', false],
      ['1 日 1 回の取得し直し', true],
    ])(
      '店が回答したら、審査の間は印を残し、«回答してください» を受信箱から下ろす（%s）',
      async (_name, isRecheck) => {
        const { booking, turn, send, shown } = await disputed();
        await send();
        expect(await openInbox(booking.id)).toEqual(['disputed']);
        await turn('under_review');
        if (isRecheck) {
          travelTo(Date.now() + 25 * HOUR);
          await api.get(PaymentJobs).hourly();
        } else await send();
        expect(await shown()).toEqual({
          status: 'under_review',
          isDisputed: true,
        });
        expect(await openInbox(booking.id)).toEqual([]);
        // 1 回に調べる件数を絞る試験の前に、終わらせておく
        jest.restoreAllMocks();
        await turn('won');
        await send();
      },
    );

    it('取り直しに失敗した申し立てが、後の申し立ての取り直しを止めない', async () => {
      const [broken, ours] = [await disputed(), await disputed()];
      await broken.send();
      await ours.send();
      await ours.turn('won');
      const events = api.get(ProviderEvents);
      const { fake } = api.get(PaymentGateways);
      const original = fake.retrieveDispute.bind(
        fake,
      ) as typeof fake.retrieveDispute;
      const calls = jest
        .spyOn(fake, 'retrieveDispute')
        .mockImplementation((accountId, id) =>
          accountId === broken.own.accountId
            ? Promise.reject(new GatewayUnavailableError('test'))
            : original(accountId, id),
        );
      const brokenCalls = () =>
        calls.mock.calls.filter(
          ([accountId]) => accountId === broken.own.accountId,
        ).length;
      travelTo(Date.now() + 25 * HOUR);
      // 1 回に調べる件数の上限が、失敗する申し立てで埋まる
      const recheck = () => run(() => events.recheckDisputes(1));
      await recheck();
      await recheck();
      await recheck();
      expect(await ours.shown()).toEqual(WON);
      expect(brokenCalls()).toBe(1);
      // 失敗した申し立ても、翌日にもう一度調べる
      await broken.turn('won');
      calls.mockRestore();
      travelTo(Date.now() + 25 * HOUR);
      await recheck();
      expect(await broken.shown()).toEqual(WON);
    });
  });

  describe('4. 店舗の決済の口座', () => {
    const changed = (own: Shop) =>
      notify('accounts', {
        id: `evt_${randomUUID()}`,
        type: 'v2.core.account[requirements].updated',
        livemode: false,
        related_object: { id: own.accountId, type: 'v2.core.account' },
      });
    const accountOf = (own: Shop) =>
      api.db.accounts.findFirstOrThrow({
        where: { provider_account_id: own.accountId },
      });

    it('古い姿を読んだ処理が遅れて書いても、停止した口座を «利用できる» に戻さない', async () => {
      const own = await openShop();
      const held = holdReply('retrieveAccount');
      const slow = changed(own);
      await held.reached();
      await api
        .get(PaymentGateways)
        .fake.setAccountState(own.accountId, 'restricted');
      await changed(own);
      const stopped = { onboarding_status: 'restricted', can_charge: false };
      expect(await accountOf(own)).toMatchObject(stopped);
      held.release();
      await slow;
      expect(await accountOf(own)).toMatchObject(stopped);
    });

    it('取り直しに失敗する口座がたまっても、ほかの口座の取り直しを止めない', async () => {
      const own = await openShop();
      const old = (hours: number) => new Date(Date.now() - hours * HOUR);
      const prefix = `acct_broken_${randomUUID()}_`;
      // 1 回に調べる件数の上限と同じ数
      await api.db.accounts.createMany({
        data: Array.from({ length: 200 }, (_, index) => ({
          organization_id: own.organizationId,
          provider: 'mock',
          provider_account_id: `${prefix}${index}`,
          created_at: old(99),
          updated_at: old(99),
          synced_at: old(99),
        })),
      });
      const { fake } = api.get(PaymentGateways);
      await fake.setAccountState(own.accountId, 'restricted');
      await api.db.accounts.updateMany({
        where: { provider_account_id: own.accountId },
        data: { updated_at: old(25), synced_at: old(25) },
      });
      const original = fake.retrieveAccount.bind(
        fake,
      ) as typeof fake.retrieveAccount;
      jest
        .spyOn(fake, 'retrieveAccount')
        .mockImplementation((id) =>
          id.startsWith(prefix)
            ? Promise.reject(new GatewayUnavailableError('test'))
            : original(id),
        );
      await api.get(PaymentJobs).hourly();
      await api.get(PaymentJobs).hourly();
      const synced = await accountOf(own);
      await api.db.accounts.deleteMany({
        where: { provider_account_id: { startsWith: prefix } },
      });
      expect(synced).toMatchObject({ can_charge: false });
    });

    it('入金の間隔を 2 人が同時に変えても、画面の値と決済会社の設定が一致する', async () => {
      const own = await openShop();
      const path = `/v1/business/organizations/${own.organizationId}/payment-account`;
      const held = holdReply<void>('setPayoutSchedule');
      const slow = own.owner.call('patch', path, { payoutSchedule: 'weekly' });
      await held.reached();
      const fast = await own.owner.call('patch', path, {
        payoutSchedule: 'monthly',
      });
      expect(fast.status).toBe(200);
      held.release();
      expect((await slow).status).toBe(200);
      const last = held.calls.mock.calls.at(-1)![1];
      expect((await accountOf(own)).payout_schedule).toBe(last);
    });
  });

  it('返金が 2 つ重なっても、先の返事が、後の返金の合計を消さない', async () => {
    const own = await openShop({ name: '前払い', kind: 'prepay' });
    const booking = await book(own);
    const main = await mainOf(booking.id);
    const refund = (amountMinor: number) =>
      own.manager.call<ReservationPaymentDetail>(
        'post',
        own.path(`/payments/${main.id}/refunds`),
        { id: randomUUID(), amountMinor, reason: 'adjustment' },
      );
    const held = holdReply('refund');
    const slow = refund(300);
    await held.reached();
    expect((await refund(500)).status).toBe(200);
    held.release();
    expect((await slow).data).toMatchObject({ main: { refundedMinor: 800 } });
  });

  async function prepaid() {
    const own = await openShop({ name: '前払い', kind: 'prepay' });
    const booking = await book(own);
    const main = await mainOf(booking.id);
    const refund = (amountMinor: number) =>
      own.manager.call<ReservationPaymentDetail>(
        'post',
        own.path(`/payments/${main.id}/refunds`),
        { id: randomUUID(), amountMinor, reason: 'adjustment' },
      );
    const refunds = async () =>
      (
        await api.db.refunds.findMany({
          where: { payment_id: main.id },
          orderBy: { created_at: 'asc' },
        })
      ).map((row) => [Number(row.amount_minor), row.status]);
    /** 記録した額と、決済会社が実際に返した額 */
    const returned = async () => [
      Number(
        (await rows(booking.id)).find((row) => row.id === main.id)!
          .refunded_minor,
      ),
      (await intentOf(own, main)).refundedMinor,
    ];
    const detail = async () =>
      (
        await own.manager.call<ReservationPaymentDetail>(
          'get',
          detailPath(own, booking.id),
        )
      ).data;
    const cancel = async (cancelledBy: 'guest' | 'store') => {
      await act(own, booking.id, 'cancel', { cancelledBy });
      await drain();
    };
    return { own, booking, main, refund, refunds, returned, detail, cancel };
  }

  describe('店が選んだ返金', () => {
    it('決済会社につながらなくても、見回りが 1 回だけ返す', async () => {
      const { main, refund, refunds, returned } = await prepaid();
      const calls = jest
        .spyOn(api.get(PaymentGateways).fake, 'refund')
        .mockRejectedValueOnce(new GatewayUnavailableError('test'))
        .mockRejectedValueOnce(new GatewayUnavailableError('test'));
      expect((await refund(2000)).data).toMatchObject({
        refunds: [{ status: 'pending' }],
      });
      const start = Date.now();
      for (const minutes of [6, 12, 18]) {
        travelTo(start + minutes * MINUTE);
        await api.get(PaymentJobs).tick();
      }
      const keys = calls.mock.calls.map(([input]) => input.idempotencyKey);
      jest.restoreAllMocks();
      expect(keys).toHaveLength(3);
      expect(new Set(keys).size).toBe(1);
      expect(await returned()).toEqual([2000, 2000]);
      expect(await refunds()).toEqual([[2000, 'succeeded']]);
      expect(await waitingOperations(main.id)).toEqual([]);
    });

    it('受け付けた直後に処理が止まっても、見回りが返す', async () => {
      const { refund, returned } = await prepaid();
      jest
        .spyOn(api.get(Settlement), 'sendRefund')
        .mockRejectedValueOnce(new Error('stopped'));
      await refund(500);
      jest.restoreAllMocks();
      expect(await returned()).toEqual([0, 0]);
      await tickLater();
      expect(await returned()).toEqual([500, 500]);
    });

    it('返した直後に処理が止まっても、予約の状態が一部返金になる', async () => {
      const { booking, refund, returned } = await prepaid();
      jest
        .spyOn(api.get(Settlement), 'settle')
        .mockRejectedValueOnce(new Error('stopped'));
      await refund(500);
      jest.restoreAllMocks();
      await tickLater();
      expect(await returned()).toEqual([500, 500]);
      expect((await reservation(booking.id)).payment_status).toBe(
        'partially_refunded',
      );
    });

    it('返事だけが届かなかった返金は、鍵の期限の後に見回っても、もう一度頼まない', async () => {
      const { refund, refunds, returned } = await prepaid();
      const { fake } = api.get(PaymentGateways);
      const original = fake.refund.bind(fake) as typeof fake.refund;
      const calls = jest
        .spyOn(fake, 'refund')
        .mockImplementationOnce(async (input) => {
          await original(input);
          throw new GatewayUnavailableError('test');
        });
      await refund(500);
      travelTo(Date.now() + 30 * HOUR);
      await api.get(PaymentJobs).tick();
      expect(calls).toHaveBeenCalledTimes(1);
      expect(await returned()).toEqual([500, 500]);
      expect(await refunds()).toEqual([[500, 'succeeded']]);
    });

    it('見回りで送り直して断られたら、受信箱に置き、店がもう一度返せる', async () => {
      const { booking, refund, refunds, returned } = await prepaid();
      jest
        .spyOn(api.get(PaymentGateways).fake, 'refund')
        .mockRejectedValueOnce(new GatewayUnavailableError('test'))
        .mockRejectedValueOnce(new GatewayRejectedError('test'));
      await refund(2000);
      travelTo(Date.now() + 6 * MINUTE);
      await api.get(PaymentJobs).tick();
      await api.get(PaymentJobs).tick();
      jest.restoreAllMocks();
      expect(await refunds()).toEqual([[2000, 'failed']]);
      expect(await openInbox(booking.id)).toEqual(['refund_failed']);
      expect(await refund(2000)).toMatchObject({ status: 200 });
      expect(await returned()).toEqual([2000, 2000]);
      expect(await openInbox(booking.id)).toEqual([]);
    });

    it('送れていない返金が残ったまま取り消しても、決まりの額より多く返さない', async () => {
      const { own, booking, refund, refunds, returned } = await prepaid();
      jest
        .spyOn(api.get(PaymentGateways).fake, 'refund')
        .mockRejectedValueOnce(new GatewayUnavailableError('test'));
      await refund(500);
      // 当日の取り消し。受け取った額の半分を残す
      travelTo(own.at(12));
      await act(own, booking.id, 'cancel', { cancelledBy: 'guest' });
      await drain();
      jest.restoreAllMocks();
      await patrol(1, 2);
      expect(await returned()).toEqual([1000, 1000]);
      expect(await refunds()).toEqual([
        [500, 'succeeded'],
        [500, 'succeeded'],
      ]);
      expect(await openInbox(booking.id)).toEqual([]);
    });
  });

  describe('決まりどおりの返金', () => {
    /** この支払いの返金だけを、初めの `times` 回断る。頼んだ鍵を返す（見回りは、ほかの試験の予約も見る） */
    const refuseRefund = (paymentId: string, times = 1) => {
      const { fake } = api.get(PaymentGateways);
      const original = fake.refund.bind(fake) as typeof fake.refund;
      const keys: string[] = [];
      jest.spyOn(fake, 'refund').mockImplementation(async (input) => {
        if (!input.idempotencyKey.includes(paymentId)) return original(input);
        keys.push(input.idempotencyKey);
        if (keys.length <= times) throw new GatewayRejectedError('test');
        return original(input);
      });
      return keys;
    };
    const cutRefund = () =>
      jest
        .spyOn(api.get(PaymentGateways).fake, 'refund')
        .mockRejectedValue(new GatewayUnavailableError('test'));
    /** 決済会社は返したが、返事だけが届かない */
    const loseReply = () => {
      const { fake } = api.get(PaymentGateways);
      const original = fake.refund.bind(fake) as typeof fake.refund;
      return jest
        .spyOn(fake, 'refund')
        .mockImplementationOnce(async (input) => {
          await original(input);
          throw new GatewayUnavailableError('test');
        });
    };

    it('断られたら店に伝え、店がすぐに返金をやり直せる', async () => {
      const { booking, main, refund, refunds, returned, detail, cancel } =
        await prepaid();
      refuseRefund(main.id);
      await cancel('store');
      jest.restoreAllMocks();
      expect(await openInbox(booking.id)).toEqual(['refund_failed']);
      expect(await detail()).toMatchObject({
        refunds: [{ status: 'failed', amountMinor: 2000 }],
        actions: { refund: { maxMinor: 2000 } },
      });
      expect(await refund(2000)).toMatchObject({
        status: 200,
        data: { paymentStatus: 'refunded' },
      });
      expect(await openInbox(booking.id)).toEqual([]);
      await patrol(1, 7, 24);
      expect(await returned()).toEqual([2000, 2000]);
      expect(await refunds()).toEqual([
        [2000, 'failed'],
        [2000, 'succeeded'],
      ]);
      expect(await waitingOperations(main.id)).toEqual([]);
    });

    it('断られるたびに間をおいて頼み直す。店に見せる «返金できなかった額» は増えない', async () => {
      const { own, booking, main, returned, detail, cancel } = await prepaid();
      const keys = refuseRefund(main.id, 2);
      await cancel('store');
      expect(keys).toHaveLength(1);
      const start = own.at(19) + 25 * HOUR;
      const shown = async () =>
        (await detail()).refunds.map((row) => [row.amountMinor, row.status]);
      for (const [hours, count] of [
        [0, 2],
        [1, 2],
        [7, 3],
        [14, 3],
      ]) {
        travelTo(start + hours * HOUR);
        await api.get(PaymentJobs).hourly();
        expect(keys).toHaveLength(count);
        jest.spyOn(Date, 'now').mockRestore();
        expect(await shown()).toEqual([
          [2000, count === 2 ? 'failed' : 'succeeded'],
        ]);
      }
      // 断られた鍵でもう一度頼むと、決済会社は同じ断りを返し続ける
      expect(new Set(keys).size).toBe(3);
      expect(await returned()).toEqual([2000, 2000]);
      expect(await openInbox(booking.id)).toEqual([]);
    });

    it('届かないまま予約を戻したら、返金をやめる。店は残りを返金できる', async () => {
      const { own, booking, main, refund, returned, detail, cancel } =
        await prepaid();
      cutRefund();
      await cancel('store');
      await act(own, booking.id, 'restore');
      await drain();
      jest.restoreAllMocks();
      await patrol(1);
      expect(await returned()).toEqual([0, 0]);
      expect(await waitingOperations(main.id)).toEqual([]);
      // やめた返金を «返金できませんでした。再度返金してください» と見せない
      expect(await detail()).toMatchObject({
        reservationStatus: 'confirmed',
        refunds: [],
      });
      expect(await openInbox(booking.id)).toEqual([]);
      expect(await refund(300)).toMatchObject({ status: 200 });
      expect(await returned()).toEqual([300, 300]);
    });

    it('届かない間に店が一部を返したら、決まりの残りだけを返す。店はさらに残りも返せる', async () => {
      const { own, booking, refund, returned, detail, cancel } =
        await prepaid();
      travelTo(own.at(12));
      cutRefund();
      // 当日の取り消し。受け取った額の半分を返す
      await cancel('guest');
      jest.restoreAllMocks();
      expect(await refund(500)).toMatchObject({ status: 200 });
      await patrolFrom(own.at(12), 1, 2);
      expect(await returned()).toEqual([1000, 1000]);
      expect((await detail()).refunds).toMatchObject([
        { status: 'succeeded', amountMinor: 500 },
        { status: 'succeeded', amountMinor: 500 },
      ]);
      expect(await refund(1000)).toMatchObject({ status: 200 });
      expect(await returned()).toEqual([2000, 2000]);
      expect(await openInbox(booking.id)).toEqual([]);
    });

    it('返事だけが届かないまま予約を戻しても、返した額を記録し、2 回返さない', async () => {
      const { own, booking, refund, refunds, returned, cancel } =
        await prepaid();
      const calls = loseReply();
      await cancel('store');
      await act(own, booking.id, 'restore');
      await drain();
      travelTo(Date.now() + 30 * HOUR);
      await api.get(PaymentJobs).tick();
      jest.spyOn(Date, 'now').mockRestore();
      expect(await returned()).toEqual([2000, 2000]);
      expect(await refunds()).toEqual([[2000, 'succeeded']]);
      expect(await refund(300)).toMatchObject({ status: 409 });
      expect(calls).toHaveBeenCalledTimes(1);
    });

    it('返事を待つ間に見回りと通知が重なっても、1 回だけ頼む', async () => {
      const { own, booking, main, refunds, returned } = await prepaid();
      const held = holdReply('refund');
      await act(own, booking.id, 'cancel', { cancelledBy: 'store' });
      const draining = drain();
      await held.reached();
      await api.get(PaymentJobs).tick();
      await run(() => api.get(Settlement).settle(booking.id));
      const early = held.calls.mock.calls.length;
      held.release();
      await draining;
      expect(early).toBe(1);
      await run(() => api.get(Settlement).sync(main.id));
      expect(held.calls).toHaveBeenCalledTimes(1);
      expect(await returned()).toEqual([2000, 2000]);
      expect(await refunds()).toEqual([[2000, 'succeeded']]);
      expect(await openInbox(booking.id)).toEqual([]);
    });

    it('頼んだ返金が決済会社に届く前に、返す額が変わっても、結果が出るまで次の返金を始めない', async () => {
      const { own, booking, main, refunds, returned } = await prepaid();
      const { fake } = api.get(PaymentGateways);
      const original = fake.refund.bind(fake) as typeof fake.refund;
      const [arrival, release] = [deferred(), deferred()];
      const calls = jest
        .spyOn(fake, 'refund')
        .mockImplementationOnce(async (input) => {
          arrival.open();
          await release.opened;
          return original(input);
        });
      travelTo(own.at(12));
      // 当日の取り消しは半分、店舗都合の取り消しは全額を返す
      await act(own, booking.id, 'cancel', { cancelledBy: 'guest' });
      const settling = run(() => api.get(Settlement).settle(booking.id));
      await arrival.opened;
      await act(own, booking.id, 'restore');
      await act(own, booking.id, 'cancel', { cancelledBy: 'store' });
      await run(() => api.get(Settlement).settle(booking.id));
      const early = calls.mock.calls.length;
      release.open();
      await settling;
      expect(early).toBe(1);
      expect(await returned()).toEqual([2000, 2000]);
      expect(await refunds()).toEqual([
        [1000, 'succeeded'],
        [1000, 'succeeded'],
      ]);
      expect(await waitingOperations(main.id)).toEqual([]);
      expect(await openInbox(booking.id)).toEqual([]);
    });

    it('断られた後に戻した予約では、«再度返金してください» を下ろす。取り消し直したら、すぐに返金する', async () => {
      const { own, booking, main, returned, detail, cancel } = await prepaid();
      refuseRefund(main.id);
      await cancel('store');
      jest.restoreAllMocks();
      expect(await openInbox(booking.id)).toEqual(['refund_failed']);
      await act(own, booking.id, 'restore');
      await drain();
      expect(await openInbox(booking.id)).toEqual([]);
      expect((await detail()).refunds).toEqual([]);
      await cancel('store');
      expect(await returned()).toEqual([2000, 2000]);
      expect(await openInbox(booking.id)).toEqual([]);
    });

    it('店が決済会社の画面で先に返していて断られたら、店に頼まない', async () => {
      const { own, booking, main, returned, detail, cancel } = await prepaid();
      await api.get(PaymentGateways).fake.refund({
        accountId: own.accountId,
        kind: 'payment',
        id: main.provider_payment_id!,
        refundId: '',
        amountMinor: 2000,
        idempotencyKey: randomUUID(),
      });
      await cancel('store');
      expect(await returned()).toEqual([2000, 2000]);
      expect(await openInbox(booking.id)).toEqual([]);
      expect((await detail()).refunds).toMatchObject([{ status: 'succeeded' }]);
    });
  });

  describe('決済会社に頼んだ結果が分からないとき', () => {
    type Money = 'createCharge' | 'chargeSaved' | 'refund' | 'capture';
    /** 決済会社は 1 回目の頼みを実行したが、返事だけが届かない */
    const loseReply = (method: Money) => {
      const { fake } = api.get(PaymentGateways);
      const original = (
        fake[method] as (input: unknown) => Promise<unknown>
      ).bind(fake) as (input: unknown) => Promise<unknown>;
      const calls = jest.spyOn(fake, method) as unknown as jest.SpyInstance<
        Promise<unknown>,
        unknown[]
      >;
      return calls.mockImplementationOnce(async (input) => {
        await original(input);
        throw new GatewayUnavailableError('test');
      });
    };
    /** 決済会社の側の支払いの全部。こちらが番号を知らないものも数える */
    const intentsOf = async (paymentId: string) =>
      (
        await api.db.provider_events.findMany({
          where: {
            type: 'mock.object',
            payload: { path: ['paymentId'], equals: paymentId },
          },
        })
      ).map((row) => {
        const intent = row.payload as { state: string; capturedMinor: number };
        return [intent.state, intent.capturedMinor];
      });
    const setHidden = (store: Shop, isHidden: boolean) =>
      api.get(PaymentGateways).fake.setHidden(store.accountId, isHidden);
    const tickAt = async (ms: number) => {
      travelTo(ms);
      await api.get(PaymentJobs).tick();
    };

    it('決まりどおりの返金の返事が届かず、見回りの時だけ口座が見えなくても、2 回返さない', async () => {
      const { own, booking, refunds, returned, cancel } = await prepaid();
      const start = own.at(12);
      travelTo(start);
      const calls = loseReply('refund');
      await cancel('guest');
      await setHidden(own, true);
      await tickAt(start + 6 * MINUTE);
      await tickAt(start + 12 * MINUTE);
      const hidden = [await refunds(), await openInbox(booking.id)];
      await setHidden(own, false);
      await patrolFrom(start, 7, 14);
      expect(await returned()).toEqual([1000, 1000]);
      // 返したかどうかが分からない間は、失敗と記録せず、店に頼まない
      expect(hidden).toEqual([[[1000, 'pending']], []]);
      expect(await refunds()).toEqual([[1000, 'succeeded']]);
      expect(await openInbox(booking.id)).toEqual([]);
      expect(calls).toHaveBeenCalledTimes(1);
    });

    it('店が選んだ返金でも、口座が見えない間に失敗とせず、受け取った額より多く返させない', async () => {
      const { own, booking, refund, refunds, returned } = await prepaid();
      loseReply('refund');
      await refund(500);
      await setHidden(own, true);
      await tickAt(Date.now() + 6 * MINUTE);
      jest.restoreAllMocks();
      expect(await refunds()).toEqual([[500, 'pending']]);
      expect(await openInbox(booking.id)).toEqual([]);
      expect(await refund(1501)).toMatchObject({ status: 422 });
      await setHidden(own, false);
      await tickAt(Date.now() + 12 * MINUTE);
      jest.restoreAllMocks();
      expect(await returned()).toEqual([500, 500]);
      expect(await refunds()).toEqual([[500, 'succeeded']]);
    });

    it('請求の返事が届かず、見回りの時だけ口座が見えなくても、客に支払いを頼まず、1 回だけ受け取る', async () => {
      const own = await openShop();
      const booking = await book(own);
      await noShow(own, booking.id);
      loseReply('chargeSaved');
      await charge(own, booking.id);
      await setHidden(own, true);
      const start = Date.now();
      await tickAt(start + 6 * MINUTE);
      await tickAt(start + 12 * MINUTE);
      const { id } = await feeOf(booking.id);
      expect(await noticesOf(id)).toEqual([]);
      expect(await feeOf(booking.id)).toMatchObject({ status: 'pending' });
      await setHidden(own, false);
      await tickAt(start + 18 * MINUTE);
      expect(await intentsOf(id)).toEqual([['succeeded', 2000]]);
      const fee = await feeOf(booking.id);
      expect(fee).toMatchObject({ status: 'succeeded' });
      expect(Number(fee.captured_minor)).toBe(2000);
      expect(await noticesOf(id)).toEqual(['fee_charged']);
      expect(await waitingOperations(id)).toEqual([]);
    });

    it('口座が見えない間に請求しても、断られたことにせず、見えるようになってから 1 回だけ受け取る', async () => {
      const own = await openShop();
      const booking = await book(own);
      await noShow(own, booking.id);
      await setHidden(own, true);
      expect(await charge(own, booking.id)).toMatchObject({
        data: { paymentStatus: 'fee_pending' },
      });
      const { id } = await feeOf(booking.id);
      expect(await feeOf(booking.id)).toMatchObject({ status: 'pending' });
      expect(await noticesOf(id)).toEqual([]);
      await setHidden(own, false);
      await tickAt(Date.now() + 6 * MINUTE);
      expect(await intentsOf(id)).toEqual([['succeeded', 2000]]);
      expect(await feeOf(booking.id)).toMatchObject({ status: 'succeeded' });
      expect(await noticesOf(id)).toEqual(['fee_charged']);
    });

    it('請求の返事が届かないまま鍵の期限を過ぎても、もう一度請求しない', async () => {
      const booking = await book(shop);
      await noShow(shop, booking.id);
      const calls = loseReply('chargeSaved');
      await charge(shop, booking.id);
      await tickAt(Date.now() + 25 * HOUR);
      const fee = await feeOf(booking.id);
      expect(await intentsOf(fee.id)).toEqual([['succeeded', 2000]]);
      expect(calls).toHaveBeenCalledTimes(1);
      expect(fee).toMatchObject({ status: 'succeeded' });
      expect(Number(fee.captured_minor)).toBe(2000);
      expect(await noticesOf(fee.id)).toEqual(['fee_charged']);
    });

    it('支払いを作った返事が届かないまま鍵の期限を過ぎて 2 つ目ができても、請求するのは行に番号を書いた 1 つだけ', async () => {
      const booking = await book(shop);
      await noShow(shop, booking.id);
      const created = loseReply('createCharge');
      const charged = jest.spyOn(api.get(PaymentGateways).fake, 'chargeSaved');
      await charge(shop, booking.id);
      expect(charged).not.toHaveBeenCalled();
      const start = Date.now();
      await tickAt(start + 25 * HOUR);
      await tickAt(start + 50 * HOUR);
      const fee = await feeOf(booking.id);
      expect(created).toHaveBeenCalledTimes(2);
      expect((await intentsOf(fee.id)).sort()).toEqual([
        ['requires_card', 0],
        ['succeeded', 2000],
      ]);
      expect(charged.mock.calls.map(([input]) => input.id)).toEqual([
        fee.provider_payment_id,
      ]);
      expect(fee).toMatchObject({ status: 'succeeded' });
      expect(Number(fee.captured_minor)).toBe(2000);
      expect(await noticesOf(fee.id)).toEqual(['fee_charged']);
    });

    it('カードを断られた返事が届かないまま鍵の期限を過ぎても、断られたカードへもう一度送らず、依頼は 1 回', async () => {
      const booking = await book(shop, 'charge_declined');
      await noShow(shop, booking.id);
      const calls = loseReply('chargeSaved');
      await charge(shop, booking.id);
      const fee = await feeOf(booking.id);
      expect(await noticesOf(fee.id)).toEqual([]);
      const start = Date.now();
      await tickAt(start + 25 * HOUR);
      await tickAt(start + 50 * HOUR);
      expect(calls).toHaveBeenCalledTimes(1);
      expect(await intentsOf(fee.id)).toEqual([['requires_card', 0]]);
      expect(await feeOf(booking.id)).toMatchObject({
        status: 'requires_action',
      });
      expect(await noticesOf(fee.id)).toEqual(['payment_request']);
    });

    it.each([
      ['届いていた', true],
      ['届いていなかった', false],
    ])(
      '請求の結果が分からないまま、同意した日数を過ぎた（%s）。つながった後に、カードへは送らない',
      async (_, isReceived) => {
        const own = await openShop();
        const booking = await book(own);
        await noShow(own, booking.id);
        const calls = isReceived
          ? loseReply('chargeSaved')
          : jest
              .spyOn(api.get(PaymentGateways).fake, 'chargeSaved')
              .mockRejectedValueOnce(new GatewayUnavailableError('test'));
        await charge(own, booking.id);
        await setHidden(own, true);
        const late = own.at(18) + 31 * DAY;
        await tickAt(late - 2 * DAY);
        await setHidden(own, false);
        for (const hours of [0, 1, 2, 26]) {
          travelTo(late + hours * HOUR);
          await api.get(PaymentJobs).tick();
          await api.get(PaymentJobs).hourly();
        }
        expect(calls).toHaveBeenCalledTimes(1);
        const fee = await feeOf(booking.id);
        expect(Number(fee.captured_minor)).toBe(isReceived ? 2000 : 0);
        expect(fee.status).toBe(isReceived ? 'succeeded' : 'failed');
        expect(await intentsOf(fee.id)).toEqual([
          isReceived ? ['succeeded', 2000] : ['cancelled', 0],
        ]);
        expect(await noticesOf(fee.id)).toEqual(
          isReceived ? ['fee_charged'] : [],
        );
        expect(await waitingOperations(fee.id)).toEqual([]);
      },
    );

    it('前払いを確定した返事が届かないまま鍵の期限を過ぎても、もう一度確定しない', async () => {
      const own = await openShop({ name: '前払い', kind: 'prepay' });
      const booking = await hold(own);
      await booking.call('post', payPath(booking.token, '/session'), {
        isAgreed: true,
      });
      const calls = loseReply('capture');
      await booking.call('post', payPath(booking.token, '/test-card'), {
        card: 'success',
      });
      expect(calls).toHaveBeenCalledTimes(1);
      await tickAt(Date.now() + 25 * HOUR);
      expect(calls).toHaveBeenCalledTimes(1);
      const main = await mainOf(booking.id);
      expect(main).toMatchObject({ status: 'succeeded' });
      expect(Number(main.captured_minor)).toBe(2000);
      expect(await waitingOperations(main.id)).toEqual([]);
    });

    it('支払いを作っている間に別の番号が行に付いたら、客に渡すのは、行に書いた番号の入力欄', async () => {
      const booking = await hold(shop);
      const main = await mainOf(booking.id);
      const { fake } = api.get(PaymentGateways);
      const original = fake.createSetup.bind(fake) as typeof fake.createSetup;
      const open = () =>
        booking.call<{ clientSecret: string }>(
          'post',
          payPath(booking.token, '/session'),
          { isAgreed: true },
        );
      const replies: string[] = [];
      jest.spyOn(fake, 'createSetup').mockImplementationOnce(async (input) => {
        const intent = await original(input);
        jest
          .spyOn(fake, 'createSetup')
          .mockImplementationOnce((other) =>
            original({ ...other, idempotencyKey: `${other.idempotencyKey}:2` }),
          );
        replies.push((await open()).data.clientSecret);
        return intent;
      });
      replies.push((await open()).data.clientSecret);
      const { provider_setup_id: id } = await mainOf(booking.id);
      expect(id).not.toBe(main.provider_setup_id);
      expect(replies).toHaveLength(2);
      for (const secret of replies) expect(secret).toContain(id!);
    });
  });

  it('決済会社に 1 日より長くつながらなくても、待っていた返金を全部送る', async () => {
    const { refund, returned } = await prepaid();
    const { fake } = api.get(PaymentGateways);
    jest
      .spyOn(fake, 'refund')
      .mockRejectedValue(new GatewayUnavailableError('test'));
    await refund(300);
    await refund(500);
    const start = Date.now();
    const reads = jest
      .spyOn(fake, 'retrieve')
      .mockRejectedValue(new GatewayUnavailableError('test'));
    travelTo(start + 25 * HOUR);
    await api.get(PaymentJobs).tick();
    reads.mockRestore();
    jest.restoreAllMocks();
    for (const minutes of [10, 20]) {
      travelTo(start + 25 * HOUR + minutes * MINUTE);
      await api.get(PaymentJobs).tick();
    }
    jest.restoreAllMocks();
    expect(await returned()).toEqual([800, 800]);
  });

  it('見回りでつまずく控えがたまっても、ほかの予約の続きを止めない', async () => {
    const [broken, ours] = [await book(shop), await book(shop)];
    await noShow(shop, ours.id);
    jest
      .spyOn(api.get(Settlement), 'chargeFee')
      .mockRejectedValueOnce(new Error('stopped'));
    await charge(shop, ours.id);
    jest.restoreAllMocks();
    const main = await mainOf(broken.id);
    // 1 回に拾う件数の上限と同じ数。どれも、ours より前に時刻が来ている
    await api.db.operations.createMany({
      data: Array.from({ length: 200 }, (_, index) => ({
        payment_id: main.id,
        kind: 'capture',
        idempotency_key: `broken:${main.id}:${index}`,
        status: 'queued',
        next_attempt_at: new Date(Date.now() - DAY),
      })),
    });
    const settlement = api.get(Settlement);
    const original = settlement.settle.bind(settlement) as Settlement['settle'];
    jest
      .spyOn(settlement, 'settle')
      .mockImplementation((id) =>
        id === broken.id
          ? Promise.reject(new GatewayUnavailableError('test'))
          : original(id),
      );
    await api.get(PaymentJobs).tick();
    await api.get(PaymentJobs).tick();
    const fee = await feeOf(ours.id);
    await api.db.operations.deleteMany({
      where: { idempotency_key: { startsWith: `broken:${main.id}:` } },
    });
    expect(fee).toMatchObject({ status: 'succeeded' });
  });

  it('選び直しでやめる手続きに、客が先に入力欄を開いていたら、決済会社の側もやめる', async () => {
    const own = await openShop({ name: '前払い', kind: 'prepay' });
    const held = await hold(own);
    const before = (await api.get(PaymentsStore).find({ ref_id: held.id }))!;
    await held.call('post', payPath(held.token, '/session'), {
      isAgreed: true,
    });
    await api.get(Settlement).abandon(before);
    const main = await mainOf(held.id);
    expect(main).toMatchObject({ status: 'cancelled' });
    expect(
      await api.get(PaymentGateways).fake.retrieve({
        accountId: own.accountId,
        kind: 'payment',
        id: main.provider_payment_id!,
      }),
    ).toMatchObject({ state: 'cancelled' });
  });

  describe('決済会社からの知らせが届かない・処理できないまま終わったとき（#2399）', () => {
    const gateway = () => api.get(PaymentGateways).fake;
    const refOf = (own: Shop, row: { provider_payment_id: string | null }) => ({
      accountId: own.accountId,
      kind: 'payment' as const,
      id: row.provider_payment_id!,
    });
    /** 決済会社は返金を受け付けたが、返事だけが届かない */
    const loseRefundReply = () => {
      const original = gateway().refund.bind(gateway()) as ReturnType<
        typeof gateway
      >['refund'];
      return jest
        .spyOn(gateway(), 'refund')
        .mockImplementationOnce(async (input) => {
          await original(input);
          throw new GatewayUnavailableError('test');
        });
    };
    const refundFailed = (
      own: Shop,
      main: { provider_payment_id: string | null },
    ) =>
      notify(
        'connect',
        eventOf(own, 'refund.failed', {
          id: `re_${randomUUID()}`,
          payment_intent: main.provider_payment_id,
        }),
      );

    it.each([
      ['決まりどおりの返金', { isByRule: true, amount: 2000 }, 'captured'],
      ['店が選んだ一部の返金', { isByRule: false, amount: 500 }, 'captured'],
      // 全額を返した予約では、新しいカードの登録を頼んでいる。前の支払いの返金も見る
      ['カードの登録し直し中', { isByRule: false, amount: 2000 }, 'pending'],
    ])(
      '1. 受け付けられた返金が後から断られ、通知が届かなくても、見回りが見つけて店に伝える（%s）',
      async (_name, { isByRule, amount }, status) => {
        const { own, booking, main, refund, refunds, cancel } = await prepaid();
        await gateway().setBalanceShort(own.accountId, true);
        if (isByRule) await cancel('store');
        else await refund(amount);
        expect(await refunds()).toEqual([[amount, 'pending']]);
        await gateway().finishRefunds(refOf(own, main), 'failed');
        travelTo(Date.now() + 2 * HOUR);
        await api.get(PaymentJobs).hourly();
        jest.restoreAllMocks();
        expect(await refunds()).toEqual([[amount, 'failed']]);
        expect(await openInbox(booking.id)).toContain('refund_failed');
        expect((await reservation(booking.id)).payment_status).toBe(status);
      },
    );

    it('2. 続けて失敗した通知も、後で調べ直す。30 日を過ぎたら、あきらめる', async () => {
      const own = await openShop();
      await gateway().setAccountState(own.accountId, 'restricted');
      const id = `evt_${randomUUID()}`;
      const reads = jest
        .spyOn(gateway(), 'retrieveAccount')
        .mockRejectedValue(new GatewayUnavailableError('test'));
      await notify('accounts', {
        id,
        type: 'v2.core.account[requirements].updated',
        livemode: false,
        related_object: { id: own.accountId, type: 'v2.core.account' },
      });
      const start = Date.now();
      const eventRow = () =>
        api.db.provider_events.findUniqueOrThrow({ where: { id } });
      for (const minutes of [3, 6, 12, 24, 48]) {
        travelTo(start + minutes * MINUTE);
        await api.get(PaymentJobs).tick();
      }
      expect(await eventRow()).toMatchObject({
        attempts: 5,
        processed_at: null,
      });
      reads.mockRestore();
      travelTo(start + 25 * HOUR);
      await api.get(PaymentJobs).tick();
      expect((await eventRow()).processed_at).not.toBeNull();
      expect(
        await api.db.accounts.findFirstOrThrow({
          where: { provider_account_id: own.accountId },
        }),
      ).toMatchObject({ can_charge: false });

      await api.db.provider_events.update({
        where: { id },
        data: { processed_at: null, attempts: 35 },
      });
      travelTo(start + 60 * DAY);
      await api.get(PaymentJobs).tick();
      expect(await eventRow()).toMatchObject({ attempts: 35 });
    });

    it('#2361 受信から 90 日を過ぎた、処理済みの通知の本文だけを消す。同じ番号の通知が再び届いても、2 回処理しない', async () => {
      const own = await openShop();
      const received = Date.now();
      const post = (id: string) =>
        notify('accounts', {
          id,
          type: 'v2.core.account[requirements].updated',
          livemode: false,
          related_object: { id: own.accountId, type: 'v2.core.account' },
        });
      const ages = { old: 91, kept: 89, unprocessed: 91 } as const;
      const ids = { old: '', kept: '', unprocessed: '' };
      for (const name of Object.keys(ages) as (keyof typeof ages)[]) {
        ids[name] = `evt_${randomUUID()}`;
        await post(ids[name]);
        await api.db.provider_events.update({
          where: { id: ids[name] },
          data: {
            received_at: new Date(received - ages[name] * DAY),
            ...(name === 'unprocessed' && { processed_at: null, attempts: 35 }),
          },
        });
      }
      const mocks = { type: 'mock.object', payload: { not: Prisma.DbNull } };
      await api.db.provider_events.updateMany({
        where: { type: 'mock.object' },
        data: {
          received_at: new Date(received - 91 * DAY),
          processed_at: new Date(received - 91 * DAY),
        },
      });
      const mockCount = await api.db.provider_events.count({ where: mocks });
      expect(mockCount).toBeGreaterThan(0);

      const { status, data } = await api.caller()<{
        cleared: number;
        unprocessed: number;
      }>('post', '/internal/payments/events/purge');
      expect(status).toBe(200);
      expect(data.cleared).toBeGreaterThanOrEqual(1);
      expect(data.unprocessed).toBeGreaterThanOrEqual(1);
      const payloadOf = async (id: string) =>
        (await api.db.provider_events.findUniqueOrThrow({ where: { id } }))
          .payload;
      const about = { kind: 'account', id: own.accountId };
      expect(await payloadOf(ids.old)).toBeNull();
      expect(await payloadOf(ids.kept)).toEqual(about);
      expect(await payloadOf(ids.unprocessed)).toEqual(about);
      expect(await api.db.provider_events.count({ where: mocks })).toBe(
        mockCount,
      );

      const reads = jest.spyOn(gateway(), 'retrieveAccount');
      await post(ids.old);
      expect(reads).not.toHaveBeenCalled();
      expect(
        await api.db.provider_events.findUniqueOrThrow({
          where: { id: ids.old },
        }),
      ).toMatchObject({
        type: 'v2.core.account[requirements].updated',
        payload: null,
        attempts: 1,
      });
      reads.mockRestore();
    });

    it('3. 店が選んだ返金の返事が届かないまま断られたら、受信箱に置く', async () => {
      const { own, booking, main, refund, refunds } = await prepaid();
      await gateway().setBalanceShort(own.accountId, true);
      loseRefundReply();
      await refund(500);
      expect(await refunds()).toEqual([[500, 'pending']]);
      await gateway().finishRefunds(refOf(own, main), 'failed');
      await refundFailed(own, main);
      expect(await refunds()).toEqual([[500, 'failed']]);
      expect(await openInbox(booking.id)).toEqual(['refund_failed']);
    });

    it('3. 返金の返事がすぐに «失敗» なら、決まりどおりの返金だけを受信箱に置く。店が画面で見ている返金は置かない', async () => {
      const failAtOnce = (
        own: Shop,
        main: { provider_payment_id: string | null },
      ) => {
        const original = gateway().refund.bind(gateway()) as ReturnType<
          typeof gateway
        >['refund'];
        jest
          .spyOn(gateway(), 'refund')
          .mockImplementationOnce(async (input) => {
            await original(input);
            return gateway().finishRefunds(refOf(own, main), 'failed');
          });
      };
      const watched = await prepaid();
      await gateway().setBalanceShort(watched.own.accountId, true);
      failAtOnce(watched.own, watched.main);
      expect((await watched.refund(500)).data).toMatchObject({
        refunds: [{ status: 'failed' }],
      });
      expect(await openInbox(watched.booking.id)).toEqual([]);

      const ruled = await prepaid();
      await gateway().setBalanceShort(ruled.own.accountId, true);
      failAtOnce(ruled.own, ruled.main);
      await ruled.cancel('store');
      expect(await ruled.refunds()).toEqual([[2000, 'failed']]);
      expect(await openInbox(ruled.booking.id)).toEqual(['refund_failed']);
    });

    it('4. 来店日より前に取り消した前払いの返金が断られたら、来店日を待たずに頼み直す', async () => {
      const { booking, refunds, returned, cancel } = await prepaid();
      jest
        .spyOn(gateway(), 'refund')
        .mockRejectedValueOnce(new GatewayRejectedError('test'));
      await cancel('store');
      expect(await refunds()).toEqual([[2000, 'failed']]);
      await patrol(2);
      expect(await refunds()).toHaveLength(1);
      await patrol(7);
      expect(await returned()).toEqual([2000, 2000]);
      expect(await openInbox(booking.id)).toEqual([]);
    });

    it('5. 請求できない間に戻した予約は、口座が使えるようになった後に、カードの登録を 1 回だけ頼む', async () => {
      const own = await openShop();
      const booking = await book(own);
      await act(own, booking.id, 'cancel', { cancelledBy: 'guest' });
      await drain();
      const setAccount = (canCharge: boolean) =>
        api.db.accounts.updateMany({
          where: { provider_account_id: own.accountId },
          data: { can_charge: canCharge },
        });
      await setAccount(false);
      await act(own, booking.id, 'restore');
      await drain();
      await patrol(1);
      expect(await rows(booking.id)).toHaveLength(1);
      await setAccount(true);
      await patrol(2, 3);
      expect(await rows(booking.id)).toHaveLength(2);
      const main = await mainOf(booking.id);
      expect(main).toMatchObject({ status: 'pending' });
      expect(await noticesOf(main.id)).toEqual(['payment_request']);
    });

    it('6. 口座の接続が切れている間は、免除できない理由を答え、免除を記録しない', async () => {
      const own = await openShop();
      const booking = await book(own, 'charge_declined');
      await noShow(own, booking.id);
      await charge(own, booking.id);
      await gateway().setHidden(own.accountId, true);
      expect(await waive(own, booking.id)).toMatchObject({
        status: 409,
        code: 'PAYMENT_ACCOUNT_DISCONNECTED',
      });
      expect(await feeOf(booking.id)).toMatchObject({
        status: 'requires_action',
      });
      await gateway().setHidden(own.accountId, false);
      expect((await waive(own, booking.id)).data).toMatchObject({
        paymentStatus: 'waived',
      });
    });

    it.each(['請求', '返金'])(
      '7. 口座の接続が切れて %s の結果が 1 日分からなければ、受信箱に 1 回だけ置き、分かったら下ろす',
      async (name) => {
        const CODE = 'payment_account_disconnected';
        const isCharge = name === '請求';
        const own = await openShop(
          isCharge ? {} : { name: '前払い', kind: 'prepay' },
        );
        const booking = await book(own);
        if (isCharge) await noShow(own, booking.id);
        await gateway().setHidden(own.accountId, true);
        if (isCharge) await charge(own, booking.id);
        else {
          await act(own, booking.id, 'cancel', { cancelledBy: 'store' });
          await drain();
        }
        const start = Date.now();
        await patrolFrom(start, 1, 20);
        expect(await openInbox(booking.id)).toEqual([]);
        await patrolFrom(start, 25, 26);
        expect(await openInbox(booking.id)).toEqual([CODE]);
        // 店が片付けた後も、つながるまで同じことを何度も知らせない
        const item = await api.db.inbox_items.findFirstOrThrow({
          where: {
            reservation_id: booking.id,
            kind: 'payment',
            status: 'open',
          },
        });
        await write(own, { type: 'inbox.resolve', id: item.id });
        await patrolFrom(start, 27, 60);
        expect(await openInbox(booking.id)).toEqual([]);
        await api.db.inbox_items.update({
          where: { id: item.id },
          data: { status: 'open' },
        });
        await gateway().setHidden(own.accountId, false);
        await patrolFrom(start, 61);
        expect(await openInbox(booking.id)).toEqual([]);
        expect((await reservation(booking.id)).payment_status).toBe(
          isCharge ? 'fee_paid' : 'refunded',
        );
      },
    );

    it('1・3. 前の支払いの返金が断られたら、払い直した後も店に伝え、予約の詳細から返金できる', async () => {
      const { own, booking, main, refunds, cancel, detail } = await prepaid();
      await gateway().setBalanceShort(own.accountId, true);
      await cancel('store');
      await act(own, booking.id, 'restore');
      await drain();
      await gateway().finishRefunds(refOf(own, main), 'failed');
      await patrol(2);
      expect(await refunds()).toEqual([[2000, 'failed']]);
      const next = await mainOf(booking.id);
      expect(next.id).not.toBe(main.id);
      await enterCard({
        id: booking.id,
        token: payLinkToken(next.id),
        call: guestCall(),
      });
      await patrol(2, 9);
      expect(await openInbox(booking.id)).toEqual(['refund_failed']);
      expect(await detail()).toMatchObject({
        main: { id: next.id, capturedMinor: 2000 },
        unreturned: [{ id: main.id, capturedMinor: 2000, refundedMinor: 0 }],
        refunds: [{ amountMinor: 2000, isUnreturned: true }],
        actions: { refund: { maxMinor: 2000 } },
      });
      await gateway().setBalanceShort(own.accountId, false);
      const { data } = await own.manager.call<ReservationPaymentDetail>(
        'post',
        own.path(`/payments/${main.id}/refunds`),
        { id: randomUUID(), amountMinor: 2000, reason: 'duplicate' },
      );
      expect(data).toMatchObject({
        unreturned: [],
        refunds: [{ status: 'succeeded' }],
      });
      expect(await openInbox(booking.id)).toEqual([]);
    });

    it('1・3. 先に頼んだ返金が断られたら、後から頼んだ別の返金が成功していても店に伝える', async () => {
      const { own, booking, main, refund, refunds, detail } = await prepaid();
      await gateway().setBalanceShort(own.accountId, true);
      await refund(500);
      await gateway().setBalanceShort(own.accountId, false);
      await refund(300);
      await gateway().finishRefunds(refOf(own, main), 'failed');
      await refundFailed(own, main);
      await patrol(2, 9);
      expect(await refunds()).toEqual([
        [500, 'failed'],
        [300, 'succeeded'],
      ]);
      expect(await openInbox(booking.id)).toEqual(['refund_failed']);
      expect((await detail()).refunds).toMatchObject([
        { amountMinor: 500, isUnreturned: true },
        { amountMinor: 300, isUnreturned: false },
      ]);
      await refund(500);
      expect(await openInbox(booking.id)).toEqual([]);
      expect((await detail()).refunds).toMatchObject([
        { isUnreturned: false },
        { isUnreturned: false },
        { amountMinor: 500, status: 'succeeded' },
      ]);
    });

    it('7. 受け付けられた返金の結果が、口座の接続が切れて 1 日分からなければ、受信箱に 1 回だけ置く', async () => {
      const { own, booking, main, refund, refunds } = await prepaid();
      await gateway().setBalanceShort(own.accountId, true);
      await refund(500);
      await gateway().setHidden(own.accountId, true);
      const start = Date.now();
      await patrolFrom(start, 2, 20);
      expect(await openInbox(booking.id)).toEqual([]);
      await patrolFrom(start, 26, 50);
      expect(await openInbox(booking.id)).toEqual([
        'payment_account_disconnected',
      ]);
      // つながれば、返金がまだ手続き中でも下ろす
      await gateway().setHidden(own.accountId, false);
      await patrolFrom(start, 52);
      expect(await openInbox(booking.id)).toEqual([]);
      await gateway().finishRefunds(refOf(own, main), 'succeeded');
      await patrolFrom(start, 54);
      expect(await refunds()).toEqual([[500, 'succeeded']]);
    });

    it('前の支払いの口座を見られなくても、新しい口座で払い直した支払いの差額を返す', async () => {
      const own = await openShop({
        name: '前払い',
        kind: 'prepay',
        noShowRateBp: 5000,
      });
      const booking = await book(own);
      const main = await mainOf(booking.id);
      const setAccount = (data: object) =>
        api.db.accounts.updateMany({
          where: { provider_account_id: own.accountId },
          data,
        });
      await gateway().setBalanceShort(own.accountId, true);
      await setAccount({ can_charge: false });
      await own.manager.call('post', own.path(`/payments/${main.id}/refunds`), {
        id: randomUUID(),
        amountMinor: 2000,
        reason: 'adjustment',
      });
      await gateway().setHidden(own.accountId, true);
      await setAccount({ onboarding_status: 'disconnected' });
      const base = `/v1/business/organizations/${own.organizationId}/payment-account`;
      await own.owner.call('post', `${base}/onboarding-link`, {});
      await own.owner.call('post', `${base}/mock-state`, { status: 'active' });
      await patrol(2);
      const next = await mainOf(booking.id);
      expect(next.id).not.toBe(main.id);
      await enterCard({
        id: booking.id,
        token: payLinkToken(next.id),
        call: guestCall(),
      });
      travelTo(own.at(19));
      await act(own, booking.id, 'no_show');
      await drain();
      await patrolFrom(own.at(19), 26, 27);
      expect(
        (await rows(booking.id)).map((row) => [
          row.id,
          Number(row.captured_minor),
          Number(row.refunded_minor),
        ]),
      ).toEqual([
        [main.id, 2000, 2000],
        [next.id, 2000, 1000],
      ]);
    });

    it('7. 当社の側の失敗・決済会社の不調では、店に接続の確認を求めない', async () => {
      const { booking, refund } = await prepaid();
      jest
        .spyOn(gateway(), 'refund')
        .mockRejectedValue(new GatewayUnavailableError('api_key_expired'));
      await refund(500);
      const start = Date.now();
      for (const hours of [1, 30]) {
        travelTo(start + hours * HOUR);
        await api.get(PaymentJobs).tick();
      }
      expect(await openInbox(booking.id)).toEqual([]);
    });

    it('10. 預かったカードで受け取れなかった請求を客が払うとき、入力欄を渡す前に本人認証を指定する', async () => {
      const booking = await book(shop, 'charge_declined');
      await noShow(shop, booking.id);
      await charge(shop, booking.id);
      const fee = await feeOf(booking.id);
      const asked = jest.spyOn(gateway(), 'requireAuthentication');
      const session = await guestCall()(
        'post',
        payPath(payLinkToken(fee.id), '/session'),
        { isAgreed: true },
      );
      expect(session).toMatchObject({ status: 200 });
      expect(asked).toHaveBeenCalledWith(refOf(shop, fee));
    });
  });
});
