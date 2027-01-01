import { randomUUID } from 'node:crypto';
import type { PolicyList, TestCard } from '@shared/contracts/payments';
import { ANY_BOOKING } from '@shared/domain/paymentPolicy';
import type { ReservationAction } from '@shared/domain/reservationStatus';
import {
  BusinessContextService,
  type StoreContext,
} from '../../src/core/business/business-context';
import { payLinkToken } from '../../src/core/business/secrets';
import { LedgerWriter, OutboxDispatcher } from '../../src/core/ledger';
import { BookingPayments } from '../../src/v1/business/payments/booking-payments';
import {
  type GatewayIntent,
  GatewayRejectedError,
  GatewayUnavailableError,
  type IntentKind,
} from '../../src/v1/business/payments/gateway/payment-gateway';
import { PaymentGateways } from '../../src/v1/business/payments/gateway/payment-gateways';
import { GuestPayService } from '../../src/v1/business/payments/guest-pay.service';
import { PaymentJobs } from '../../src/v1/business/payments/payment-jobs.service';
import { ProviderEvents } from '../../src/v1/business/payments/provider-events.service';
import { ReservationPayments } from '../../src/v1/business/payments/reservation-payments.service';
import { startTestApi, type TestApi } from './support/api';
import {
  createTestStore,
  DATE,
  passSecondFactor,
  type TestStore,
} from './support/store';

/**
 * #2363 決済会社への頼みが途中で止まる・返事が届かない・断られる・口座が見えない・鍵の期限が切れる・同時に動く、を
 * 無作為に混ぜ、収まった後に、決済会社の側の額・台帳の額・客への依頼の回数を照合する。
 * 乱数の種は固定してある。順序を固定した試験は payments.int-spec.ts にある。
 */
const SEEDS = [1, 2, 3, 4];
const ROUNDS = 16;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** 来店日に客が取り消したときのキャンセル料。受け取った代金では、残す額と返す額が同じになる */
const DUE = 1000;
const PAID = 2000;
/** 客が画面で払うときのカード。預かったカードと見分ける */
const GUEST_CARD = { name: 'success_jcb', last4: '0000' } as const;

type Kind = 'card_guarantee' | 'prepay';
type Shop = TestStore & { kind: Kind; accountId: string; policyId: string };
type Case = {
  id: string;
  store: Shop;
  /** 客が開いた入力欄の、決済会社の番号 */
  opened: string[];
  /** 取り消しで返すことになった額の、いちばん大きいもの */
  mostBackMinor: number;
};

let api: TestApi;
let card: Shop;
let prepay: Shop;
beforeAll(async () => {
  api = await startTestApi();
  card = await openShop('card_guarantee');
  prepay = await openShop('prepay');
}, 120_000);
afterEach(() => jest.restoreAllMocks());
afterAll(() => api.close());

const fakeGateway = () => api.get(PaymentGateways).fake;
const travelTo = (ms: number) =>
  jest.spyOn(Date, 'now').mockImplementation(() => ms);
const run = <T>(work: () => Promise<T>) =>
  api
    .get(BusinessContextService)
    .runAs({ kind: 'system', job: 'payment' }, work);
const sum = (values: readonly number[]) =>
  values.reduce((total, value) => total + value, 0);

/** 種を固定した乱数（mulberry32） */
const randomFrom = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
  return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
};

async function openShop(kind: Kind): Promise<Shop> {
  const store = await createTestStore(api, { tables: 40 });
  await passSecondFactor(api, store.manager);
  const accountId = `acct_mock_${randomUUID()}`;
  await fakeGateway().setAccountState(accountId, 'active');
  await api.db.accounts.create({
    data: {
      organization_id: store.organizationId,
      provider: 'mock',
      provider_account_id: accountId,
      onboarding_status: 'active',
      can_charge: true,
      can_payout: true,
      store_accounts: { create: { store_id: store.storeId } },
    },
  });
  const policy = await store.manager.call<PolicyList>(
    'post',
    store.path('/payment-policies'),
    {
      name: '席だけの予約',
      kind,
      conditions: { ...ANY_BOOKING, courseIds: [], daysOfWeek: [] },
      amountMinor: PAID / 2,
      amountPer: 'person',
      tiers: [{ unit: 'day', before: 0, rateBp: (DUE / PAID) * 10_000 }],
      noShowRateBp: 10_000,
      averageSpendMinor: null,
      basisNote: 'お一人の平均から',
      autoChargeAfterHours: null,
    },
  );
  expect(policy).toMatchObject({ status: 201 });
  return { ...store, kind, accountId, policyId: policy.data.items[0].id };
}

/** 客の入力欄を開き、決済会社の番号を返す */
async function openSession(paymentId: string): Promise<string> {
  const origin = { ip: '10.0.0.1', userAgent: null };
  const session = await api
    .get(GuestPayService)
    .session(payLinkToken(paymentId), 'ja', origin);
  return session.clientSecret.replace('_secret_mock', '');
}
const enterCard = (store: Shop, id: string, name: TestCard, kind: IntentKind) =>
  fakeGateway().enterCard(
    { accountId: store.accountId, kind, id },
    name,
    false,
  );

/** カードか代金を預かり、決まった予約 */
async function book(store: Shop, name: TestCard): Promise<Case> {
  const command = store.newReservation({ source: 'store_page', hold: true });
  const { code } = await api.get(LedgerWriter).write({
    storeId: store.storeId,
    serviceDate: DATE,
    mutationId: randomUUID(),
    command,
    channel: 'web',
    actor: { kind: 'guest', userId: null },
  });
  expect(code).toBe('ok');
  const { id } = command;
  await api.get(BookingPayments).begin({
    storeId: store.storeId,
    reservationId: id,
    agreedPolicyId: store.policyId,
  });
  const main = await api.db.payments.findFirstOrThrow({
    where: { ref_id: id },
  });
  const intentId = await openSession(main.id);
  const isCard = store.kind === 'card_guarantee';
  await enterCard(store, intentId, name, isCard ? 'setup' : 'payment');
  await api.get(GuestPayService).sync(payLinkToken(main.id), 'ja');
  expect(
    await api.db.reservations.findUniqueOrThrow({ where: { id } }),
  ).toMatchObject({
    status: 'confirmed',
    payment_status: isCard ? 'card_saved' : 'captured',
  });
  return { id, store, opened: [], mostBackMinor: 0 };
}

const paymentsOf = (id: string) =>
  api.db.payments.findMany({
    where: { ref_id: id },
    orderBy: { created_at: 'asc' },
    include: { refunds: true, operations: true },
  });
/** 決済会社の側の支払いの全部。こちらが番号を知らないものも数える */
const atProvider = async (paymentId: string) =>
  (
    await api.db.provider_events.findMany({
      where: {
        type: 'mock.object',
        payload: { path: ['paymentId'], equals: paymentId },
      },
    })
  ).map((row) => row.payload as unknown as GatewayIntent);
/** 客への連絡の登録の回数 */
const told = (topic: string, paymentId: string) =>
  api.db.outbox.count({
    where: { topic, payload: { path: ['paymentId'], equals: paymentId } },
  });

/** 決まりと違うこと・終わっていないことを全部あげる */
async function problemsOf({ id, store, mostBackMinor }: Case) {
  const found: string[] = [];
  const check = (isRight: boolean, text: string) => {
    if (!isRight) found.push(`${store.kind} ${text}`);
  };
  const reservation = await api.db.reservations.findUniqueOrThrow({
    where: { id },
  });
  let feeMinor = 0;
  for (const row of await paymentsOf(id)) {
    const intents = await atProvider(row.id);
    const captured = sum(intents.map((intent) => intent.capturedMinor));
    const refunded = sum(intents.map((intent) => intent.refundedMinor));
    const noted = [Number(row.captured_minor), Number(row.refunded_minor)];
    check(
      captured === noted[0] && refunded === noted[1],
      `${row.purpose}: 台帳 ${noted.join('/')}、決済会社 ${captured}/${refunded}`,
    );
    for (const refund of row.refunds) {
      const sent = intents
        .flatMap((intent) => intent.refunds)
        .filter((item) => item.refundId === refund.id);
      check(
        refund.status === (sent.length > 0 ? 'succeeded' : 'failed') &&
          sent.length <= 1,
        `返金 ${Number(refund.amount_minor)}: 台帳 ${refund.status}、決済会社 ${sent.length} 件`,
      );
    }
    const waiting = row.operations.filter((item) =>
      ['queued', 'sent'].includes(item.status),
    );
    check(
      waiting.length === 0,
      `残った控え ${waiting.map((item) => item.kind).join()}`,
    );
    if (row.purpose === 'cancellation_fee') {
      feeMinor += captured;
      const isSavedCard = intents.some(
        (intent) =>
          intent.capturedMinor > 0 && intent.card?.last4 !== GUEST_CARD.last4,
      );
      const asked = await told('message.payment_request', row.id);
      check(
        asked <= (isSavedCard ? 0 : 1),
        `支払いの依頼 ${asked} 回（預かったカードで成立: ${isSavedCard}）`,
      );
      const charged = await told('message.fee_charged', row.id);
      check(
        charged === (captured > 0 ? 1 : 0),
        `完了の連絡 ${charged} 回（受け取り ${captured}）`,
      );
      check(
        ['succeeded', 'failed', 'cancelled'].includes(row.status),
        `終わらない請求 ${row.status}`,
      );
    }
    if (noted[0] === PAID) {
      const isGuest = reservation.cancelled_by === 'guest';
      const isCancelled = reservation.status === 'cancelled';
      const leastMinor = !isCancelled ? 0 : isGuest ? PAID - DUE : PAID;
      const chosenMinor = sum(
        row.refunds
          .filter((item) => item.reason === 'adjustment')
          .filter((item) => item.status === 'succeeded')
          .map((item) => Number(item.amount_minor)),
      );
      check(
        refunded >= leastMinor &&
          refunded <= Math.min(PAID, mostBackMinor + chosenMinor),
        `返金の合計 ${refunded}（決まり ${leastMinor}〜${mostBackMinor}、店が選んだ額 ${chosenMinor}）`,
      );
    }
  }
  check(feeMinor <= DUE, `キャンセル料の合計 ${feeMinor}`);
  return found;
}

it.each(SEEDS)(
  '途中の停止・返事の消失・断り・見えない口座・鍵の期限切れ・同時の実行が混ざっても、額と依頼の回数は決まりどおりで、必ず終わる（種 %i）',
  async (seed) => {
    const random = randomFrom(seed);
    const pick = <T>(items: readonly T[]): T =>
      items[Math.floor(random() * items.length)];
    const cases = await run(() =>
      Promise.all([
        book(card, 'success'),
        book(card, 'success'),
        book(card, 'success'),
        book(card, 'charge_declined'),
        book(card, 'insufficient_funds'),
        book(prepay, 'success'),
        book(prepay, 'success'),
        book(prepay, 'success'),
      ]),
    );

    // ---- 決済会社の乱れ ----
    const fake = fakeGateway();
    const pause = () =>
      new Promise((resolve) => setTimeout(resolve, random() * 5));
    let isCalm = false;
    const disturb = (method: string, isMoney: boolean) => {
      const gateway = fake as unknown as Record<
        string,
        (input: unknown) => Promise<unknown>
      >;
      const original = gateway[method];
      jest.spyOn(gateway, method).mockImplementation(async (input) => {
        if (isCalm) return original(input);
        const fate = random();
        await pause();
        if (fate < 0.05) throw new GatewayUnavailableError('unreached');
        if (fate < 0.1) throw new Error('stopped before');
        if (fate < 0.15 && isMoney) throw new GatewayRejectedError('refused');
        const reply = await original(input);
        await pause();
        if (fate < 0.2) throw new Error('stopped after');
        if (fate < (isMoney ? 0.5 : 0.25)) {
          throw new GatewayUnavailableError('reply lost');
        }
        return reply;
      });
    };
    for (const method of ['createCharge', 'chargeSaved', 'refund']) {
      disturb(method, true);
    }
    for (const method of ['createPayment', 'retrieve', 'cancel']) {
      disturb(method, false);
    }

    // ---- 店・客・通知・見回りの操作 ----
    let now = card.at(12);
    const jobs = api.get(PaymentJobs);
    const payments = api.get(ReservationPayments);
    const contextOf = ({ storeId, organizationId }: Shop) =>
      ({ storeId, organizationId, isDemo: false }) as StoreContext;
    const move = async (
      item: Case,
      action: ReservationAction,
      cancelledBy?: 'guest' | 'store',
    ) => {
      const { code } = await api.get(LedgerWriter).write({
        storeId: item.store.storeId,
        serviceDate: DATE,
        mutationId: randomUUID(),
        command: {
          type: 'reservation.action',
          id: item.id,
          action,
          ...(cancelledBy ? { cancelledBy } : {}),
        },
        channel: 'staff',
        actor: { kind: 'guest', userId: null },
      });
      if (code !== 'ok' || !cancelledBy) return;
      const backMinor = cancelledBy === 'guest' ? PAID - DUE : PAID;
      item.mostBackMinor = Math.max(item.mostBackMinor, backMinor);
    };
    const onFee = (item: Case, action: 'charge' | 'waive') =>
      payments.actOnFee(contextOf(item.store), item.id, {
        action,
        ...(action === 'charge' ? { amountMinor: DUE } : {}),
        reason: null,
      });
    const refund = async (item: Case) => {
      const [main] = await paymentsOf(item.id);
      await payments.refund(contextOf(item.store), main.id, {
        id: randomUUID(),
        amountMinor: pick([200, 500]),
        reason: 'adjustment',
      });
    };
    const openLink = async (item: Case) => {
      const fee = (await paymentsOf(item.id)).at(-1)!;
      if (fee.purpose !== 'cancellation_fee') return;
      item.opened.push(await openSession(fee.id));
    };
    const pay = async (item: Case) => {
      if (item.opened.length === 0) return;
      const id = pick(item.opened);
      await enterCard(item.store, id, GUEST_CARD.name, 'payment');
    };
    const notify = async (item: Case) => {
      const row = pick(await paymentsOf(item.id));
      for (const { id, kind } of await atProvider(row.id)) {
        await api.get(ProviderEvents).receive({
          id: `evt_${randomUUID()}`,
          type: 'payment_intent.updated',
          accountId: item.store.accountId,
          isLive: false,
          about: { kind, id },
        });
      }
    };
    const actionOn = (item: Case) =>
      pick<() => Promise<unknown>>([
        ...(item.store === card
          ? [
              () => onFee(item, 'charge'),
              () => onFee(item, 'charge'),
              () => onFee(item, 'waive'),
              () => openLink(item),
              () => openLink(item),
              () => pay(item),
              () => pay(item),
            ]
          : [() => refund(item)]),
        () => move(item, 'cancel', 'guest'),
        () => move(item, 'restore'),
        () => (random() < 0.3 ? move(item, 'cancel', 'store') : notify(item)),
        () => jobs.hourly(),
      ]);
    const together = async (work: readonly (() => Promise<unknown>)[]) => {
      await Promise.allSettled(work.map((action) => run(action)));
      await api.get(OutboxDispatcher).drain();
    };

    travelTo(now);
    await together(cases.map((item) => () => move(item, 'cancel', 'guest')));
    await together(
      cases
        .filter(({ store }) => store === card)
        .map((item) => () => onFee(item, 'charge')),
    );
    for (let round = 0; round < ROUNDS; round++) {
      for (const { accountId } of [card, prepay]) {
        await fake.setHidden(accountId, random() < 0.35);
      }
      // 見回りがやり直す 5 分、断られた返金を頼み直す 6 時間、鍵の期限の 1 日を、それぞれ越える
      now += pick([MINUTE, 6 * MINUTE, 6 * MINUTE, 7 * HOUR, 25 * HOUR]);
      travelTo(now);
      await together([
        () => jobs.tick(),
        ...Array.from({ length: 5 }, () => actionOn(pick(cases))),
      ]);
    }

    // ---- 乱れが収まった後、見回りだけで終わる ----
    isCalm = true;
    for (const { accountId } of [card, prepay]) {
      await fake.setHidden(accountId, false);
    }
    // 試し直し（請求から 1・3・7 日）と、支払いのリンクの期限（14 日）を越える
    for (const hours of [0.2, 1, 7, 26, 27, 80, 170, 340, 341]) {
      travelTo(now + hours * HOUR);
      await jobs.tick();
      await jobs.hourly();
      await api.get(OutboxDispatcher).drain();
    }
    const problems: string[] = [];
    for (const item of cases) problems.push(...(await problemsOf(item)));
    expect(problems).toEqual([]);
  },
  60_000,
);
