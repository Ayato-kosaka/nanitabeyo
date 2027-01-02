import { createHash } from 'node:crypto';
import type { TestCard } from '@shared/contracts/payments';
import type { Prisma } from '../../../../../../shared/prisma/client';
import type { BusinessTransaction } from '../../../../core/business';
import {
  type AccountSnapshot,
  GatewayAccountHiddenError,
  type GatewayDispute,
  type GatewayIntent,
  GatewayRejectedError,
  type IntentRef,
  type MockControls,
  type PaymentGateway,
} from './payment-gateway';

const DAY = 86_400_000;
/** 決済会社が鍵を覚えている時間。過ぎた鍵は、新しい依頼として扱われる */
const KEY_TTL_MS = DAY;

/** 試し用のカードの結果。決済会社が公開しているテスト用のカードと同じ動きにする */
export const TEST_CARD_RULES: Readonly<
  Record<
    TestCard,
    {
      brand: string;
      last4: string;
      /** 登録・支払いの画面で、本人確認が出る */
      needsAuthentication?: boolean;
      /** 画面の入力で断られる */
      declinesOnEntry?: string;
      /** 客のいない所での請求が断られる */
      declinesLater?: string;
    }
  >
> = {
  success: { brand: 'visa', last4: '0003' },
  success_jcb: { brand: 'jcb', last4: '0000' },
  authentication_on_setup: {
    brand: 'visa',
    last4: '3155',
    needsAuthentication: true,
  },
  authentication_always: {
    brand: 'visa',
    last4: '3184',
    needsAuthentication: true,
    declinesLater: 'authentication_required',
  },
  charge_declined: {
    brand: 'visa',
    last4: '0341',
    declinesLater: 'generic_decline',
  },
  insufficient_funds: {
    brand: 'visa',
    last4: '3178',
    needsAuthentication: true,
    declinesLater: 'insufficient_funds',
  },
  declined: {
    brand: 'visa',
    last4: '0002',
    declinesOnEntry: 'generic_decline',
  },
};

type FakeIntent = Omit<GatewayIntent, 'refunds'> & {
  type: 'intent';
  accountId: string;
  isManualCapture: boolean;
  refunds: GatewayIntent['refunds'];
  testCard: TestCard | null;
  openedMs: number;
  /** 効いた鍵と、その時刻。期限の中では、同じ鍵の呼び出しを 2 回効かせない */
  doneKeys: Record<string, number>;
};
type FakeCard = {
  type: 'card';
  testCard: TestCard;
  isDetached: boolean;
  /** 残高不足のカードは、2 回目の請求から通る（給料日のあと、のように） */
  attempts: number;
};
type FakeAccount = AccountSnapshot & {
  type: 'account';
  isBalanceShort?: boolean;
  isHidden?: boolean;
};
type FakeDispute = GatewayDispute & { type: 'dispute' };
type FakeObject = FakeIntent | FakeCard | FakeAccount | FakeDispute;

/**
 * #2197 お試しの相手。お金は動かず、外にもつながらない。
 *
 * 【設計】本物と同じ «いまの姿» を返すので、店の操作・台帳・請求の判定は 1 行も分けずに通る。
 * API は何台も動くので、姿は DB（`payments.provider_events` の `mock.object`）に置く。
 * カード番号は受け取らない。選んだ «カードの種類» だけを覚える。
 */
export class FakeGateway implements PaymentGateway, MockControls {
  readonly provider = 'mock';
  readonly isLive = false;
  readonly publishableKey = null;

  constructor(private readonly transaction: BusinessTransaction) {}

  createSetup: PaymentGateway['createSetup'] = (input) =>
    this.openIntent('seti', input.idempotencyKey, {
      accountId: input.accountId,
      kind: 'setup',
      paymentId: input.tags.paymentId,
      customerId: idFrom('cus', input.idempotencyKey),
    });

  createPayment: PaymentGateway['createPayment'] = (input) =>
    this.openIntent('pi', input.idempotencyKey, {
      accountId: input.accountId,
      kind: 'payment',
      paymentId: input.tags.paymentId,
      amountMinor: input.amountMinor,
      isManualCapture: input.isManualCapture,
    });

  createCharge: PaymentGateway['createCharge'] = (input) =>
    this.openIntent('pi', input.idempotencyKey, {
      accountId: input.accountId,
      kind: 'payment',
      paymentId: input.tags.paymentId,
      amountMinor: input.amountMinor,
      customerId: input.customerId,
    });

  chargeSaved: PaymentGateway['chargeSaved'] = ({
    paymentMethodId,
    idempotencyKey,
    ...ref
  }) =>
    this.changeIntent(ref, idempotencyKey, async (intent, tx) => {
      // 本物と同じ。終わった支払いは、もう確定できない
      if (!['requires_card', 'requires_action'].includes(intent.state)) {
        throw new GatewayRejectedError('payment_intent_unexpected_state');
      }
      const card = await this.read<FakeCard>(paymentMethodId, tx);
      if (!card || card.isDetached) {
        throw new GatewayRejectedError('payment_method_not_attached');
      }
      const rule = TEST_CARD_RULES[card.testCard];
      const attempts = card.attempts + 1;
      await this.write(paymentMethodId, { ...card, attempts }, tx);
      const shown = {
        card: { brand: rule.brand, last4: rule.last4 },
        paymentMethodId,
      };
      const isPaidNow =
        !rule.declinesLater ||
        (rule.declinesLater === 'insufficient_funds' && attempts > 1);
      if (!isPaidNow) {
        return {
          ...shown,
          state: 'requires_card',
          failureCode: rule.declinesLater,
        };
      }
      return {
        ...shown,
        state: 'succeeded',
        capturedMinor: intent.amountMinor,
        failureCode: null,
        feeMinor: 0,
      };
    });

  retrieve: PaymentGateway['retrieve'] = async (ref) => {
    await this.mustSee(ref.accountId);
    const intent = await this.read<FakeIntent>(ref.id);
    if (intent?.type !== 'intent' || intent.accountId !== ref.accountId) {
      throw new GatewayRejectedError('resource_missing');
    }
    return view(intent);
  };

  /** 本人認証の要否は、選んだカードの種類で決まる */
  requireAuthentication: PaymentGateway['requireAuthentication'] = (ref) =>
    this.retrieve(ref);

  capture: PaymentGateway['capture'] = (input) =>
    this.changeIntent(input, input.idempotencyKey, (intent) => {
      if (intent.state !== 'authorized') {
        throw new GatewayRejectedError('payment_intent_unexpected_state');
      }
      if (
        intent.captureBeforeMs !== null &&
        intent.captureBeforeMs < Date.now()
      )
        throw new GatewayRejectedError('charge_expired_for_capture');
      return {
        state: 'succeeded',
        capturedMinor: Math.min(input.amountMinor, intent.amountMinor),
        feeMinor: 0,
      };
    });

  cancel: PaymentGateway['cancel'] = (ref) =>
    this.changeIntent(ref, null, (intent) =>
      intent.state === 'succeeded' || intent.state === 'card_saved'
        ? {}
        : { state: 'cancelled' },
    );

  refund: PaymentGateway['refund'] = (input) =>
    this.changeIntent(input, input.idempotencyKey, async (intent, tx) => {
      const account = await this.read<FakeAccount>(input.accountId, tx);
      if (intent.capturedMinor - intent.refundedMinor < input.amountMinor) {
        throw new GatewayRejectedError('charge_already_refunded');
      }
      return {
        refundedMinor: intent.refundedMinor + input.amountMinor,
        refunds: [
          ...intent.refunds,
          {
            // 期限を過ぎた鍵では、もう 1 件の返金になる
            id: idFrom(
              're',
              `${input.idempotencyKey}#${intent.refunds.length}`,
            ),
            refundId: input.refundId || null,
            amountMinor: input.amountMinor,
            status: account?.isBalanceShort ? 'pending' : 'succeeded',
          },
        ],
      };
    });

  setBalanceShort: MockControls['setBalanceShort'] = (id, isBalanceShort) =>
    this.change<FakeAccount>(id, (account) => ({ ...account, isBalanceShort }));

  setHidden: MockControls['setHidden'] = (id, isHidden) =>
    this.change<FakeAccount>(id, (account) => ({ ...account, isHidden }));

  finishRefunds: MockControls['finishRefunds'] = (ref, status) =>
    this.changeIntent(ref, null, (intent) => {
      const waiting = intent.refunds.filter(
        (refund) => refund.status === 'pending',
      );
      const backMinor = waiting.reduce((sum, row) => sum + row.amountMinor, 0);
      return {
        refunds: intent.refunds.map((refund) =>
          refund.status === 'pending' ? { ...refund, status } : refund,
        ),
        // 断られた分は、店の残高に戻る
        refundedMinor:
          intent.refundedMinor - (status === 'failed' ? backMinor : 0),
      };
    });

  detachCard: PaymentGateway['detachCard'] = async ({
    accountId,
    paymentMethodId,
  }) => {
    await this.mustSee(accountId);
    await this.change<FakeCard>(paymentMethodId, (card) => ({
      ...card,
      isDetached: true,
    }));
  };

  retrieveDispute: PaymentGateway['retrieveDispute'] = async (account, id) => {
    await this.mustSee(account);
    const dispute = await this.read<FakeDispute>(id);
    if (!dispute) throw new GatewayRejectedError('resource_missing');
    return dispute;
  };

  createAccount: PaymentGateway['createAccount'] = async (input) => {
    const id = idFrom('acct', input.idempotencyKey);
    const existing = await this.read<FakeAccount>(id);
    if (existing) return existing;
    const account = accountIn('pending', id);
    await this.write(id, account);
    return account;
  };

  retrieveAccount: PaymentGateway['retrieveAccount'] = async (id) => {
    const account = await this.read<FakeAccount>(id);
    return account && !account.isHidden
      ? account
      : accountIn('disconnected', id);
  };

  /** 本物の登録の画面は無いので、同じ画面へ戻す。状態は «お試し» の操作で動かす */
  createOnboardingLink: PaymentGateway['createOnboardingLink'] = (input) =>
    Promise.resolve({
      url: input.returnUrl,
      expiresMs: Date.now() + 5 * 60_000,
    });

  setPayoutSchedule: PaymentGateway['setPayoutSchedule'] = () =>
    Promise.resolve();

  setAccountState: MockControls['setAccountState'] = async (id, state) => {
    const account = accountIn(state, id);
    await this.write(id, account);
    return account;
  };

  enterCard: MockControls['enterCard'] = (ref, card, isRefused) => {
    const rule = TEST_CARD_RULES[card];
    return this.changeIntent(ref, null, async (intent, tx) => {
      if (
        intent.state !== 'requires_card' &&
        intent.state !== 'requires_action'
      ) {
        return {};
      }
      const shown = { brand: rule.brand, last4: rule.last4 };
      if (rule.declinesOnEntry) {
        return {
          state: 'requires_card',
          failureCode: rule.declinesOnEntry,
          card: shown,
        };
      }
      if (rule.needsAuthentication && isRefused) {
        return {
          state: 'requires_card',
          failureCode:
            ref.kind === 'setup'
              ? 'setup_intent_authentication_failure'
              : 'payment_intent_authentication_failure',
          card: shown,
        };
      }
      const paymentMethodId = idFrom('pm', `${ref.id}:${card}:${Date.now()}`);
      await this.write(
        paymentMethodId,
        { type: 'card', testCard: card, isDetached: false, attempts: 0 },
        tx,
      );
      const isSaved = ref.kind === 'setup';
      return {
        state: isSaved
          ? 'card_saved'
          : intent.isManualCapture
            ? 'authorized'
            : 'succeeded',
        card: shown,
        paymentMethodId,
        failureCode: null,
        testCard: card,
        capturedMinor:
          isSaved || intent.isManualCapture ? 0 : intent.amountMinor,
        captureBeforeMs:
          !isSaved && intent.isManualCapture ? Date.now() + 30 * DAY : null,
      };
    });
  };

  /** 期限の中の同じ鍵には、本物と同じく、作ったときの返事をそのまま返す */
  private async openIntent(
    prefix: string,
    key: string,
    fields: Pick<FakeIntent, 'accountId' | 'kind' | 'paymentId'> &
      Partial<FakeIntent>,
    round = 0,
  ): Promise<GatewayIntent> {
    await this.mustSee(fields.accountId);
    const openedMs = Date.now();
    const id = idFrom(prefix, round === 0 ? key : `${key}#${round}`);
    const intent: FakeIntent = {
      type: 'intent',
      id,
      state: 'requires_card',
      amountMinor: 0,
      capturedMinor: 0,
      refundedMinor: 0,
      feeMinor: null,
      clientSecret: `${id}_secret_mock`,
      customerId: null,
      paymentMethodId: null,
      card: null,
      captureBeforeMs: null,
      failureCode: null,
      refunds: [],
      isManualCapture: false,
      testCard: null,
      openedMs,
      doneKeys: {},
      ...fields,
    };
    const { count } = await this.transaction.db.provider_events.createMany({
      data: [rowOf(id, intent)],
      skipDuplicates: true,
    });
    if (count === 0) {
      const existing = (await this.read<FakeIntent>(id))!;
      const isKnownKey = openedMs - existing.openedMs < KEY_TTL_MS;
      if (!isKnownKey) return this.openIntent(prefix, key, fields, round + 1);
    }
    return view(intent);
  }

  private async changeIntent(
    ref: IntentRef,
    key: string | null,
    work: (
      intent: FakeIntent,
      tx: Prisma.TransactionClient,
    ) => Partial<FakeIntent> | Promise<Partial<FakeIntent>>,
  ): Promise<GatewayIntent> {
    await this.mustSee(ref.accountId);
    return this.transaction.run(async (tx) => {
      await tx.$executeRaw`SELECT 1 FROM payments.provider_events WHERE id = ${rowId(ref.id)} FOR UPDATE`;
      const intent = await this.read<FakeIntent>(ref.id, tx);
      if (intent?.type !== 'intent' || intent.accountId !== ref.accountId) {
        throw new GatewayRejectedError('resource_missing');
      }
      const now = Date.now();
      const isDone =
        key !== null && now - (intent.doneKeys[key] ?? -Infinity) < KEY_TTL_MS;
      if (isDone) return view(intent);
      const next: FakeIntent = {
        ...intent,
        ...(await work(intent, tx)),
        doneKeys: { ...intent.doneKeys, ...(key ? { [key]: now } : {}) },
      };
      await this.write(ref.id, next, tx);
      return view(next);
    });
  }

  private async mustSee(accountId: string): Promise<void> {
    const account = await this.read<FakeAccount>(accountId);
    if (account?.isHidden) {
      throw new GatewayAccountHiddenError('account_invalid');
    }
  }

  private async change<T extends FakeObject>(id: string, work: (row: T) => T) {
    const row = await this.read<T>(id);
    if (row) await this.write(id, work(row));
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

  /** 試験と、手元の «不審請求» の再現からも使う */
  async write(
    id: string,
    object: FakeObject,
    tx: Prisma.TransactionClient = this.transaction.db,
  ): Promise<void> {
    const row = rowOf(id, object);
    await tx.provider_events.upsert({
      where: { id: row.id },
      create: row,
      update: { payload: row.payload },
      select: { id: true },
    });
  }
}

const rowId = (id: string) => `mock:${id}`;
const rowOf = (id: string, object: FakeObject) => ({
  id: rowId(id),
  provider: 'mock',
  type: 'mock.object',
  payload: object as unknown as Prisma.InputJsonObject,
  processed_at: new Date(),
});
const idFrom = (prefix: string, key: string) =>
  `${prefix}_mock_${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;

function view(intent: FakeIntent): GatewayIntent {
  const {
    type: _type,
    accountId: _accountId,
    isManualCapture: _isManualCapture,
    testCard: _testCard,
    openedMs: _openedMs,
    doneKeys: _doneKeys,
    ...rest
  } = intent;
  return rest;
}

function accountIn(state: AccountSnapshot['state'], id: string): FakeAccount {
  return {
    type: 'account',
    id,
    isLive: false,
    state,
    canCharge: state === 'active',
    canPayout: state === 'active' || state === 'restricted',
    requirements:
      state === 'pending'
        ? [
            'identity.business_details',
            'identity.individual.documents',
            'configuration.merchant.bank_account',
          ]
        : state === 'restricted'
          ? ['identity.individual.documents']
          : [],
    dueMs: null,
  };
}
