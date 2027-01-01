import { Injectable } from '@nestjs/common';
import {
  type OnboardingLink,
  PAYOUT_SCHEDULES,
  type PaymentAccount,
  type PaymentAccountStatus,
  type PayoutSchedule,
  type RequirementGroup,
} from '@shared/contracts/payments';
import type { accounts, Prisma } from '../../../../../shared/prisma/client';
import { env } from '../../../core/config/env';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type Tx,
  unavailable,
} from '../../../core/business';
import { askGateway } from './gateway/ask-gateway';
import {
  type AccountSnapshot,
  type GatewayProvider,
  GatewayUnavailableError,
  type PaymentGateway,
} from './gateway/payment-gateway';
import { PaymentGateways } from './gateway/payment-gateways';
import { MAX_TRIES, PRACTICE_ACCOUNT } from './payments.store';

const STALE_MS = 60_000;

/** 客のカードを受けるときの相手。店が口座をまだ持っていなければ canCharge = false */
export type StoreAccount = {
  gateway: PaymentGateway;
  rowId: string | null;
  accountId: string | null;
  status: PaymentAccountStatus;
  canCharge: boolean;
};

/** #2197 店の受取口座。会社に 1 つ作り、店どうしで共有する */
@Injectable()
export class PaymentAccounts {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly gateways: PaymentGateways,
    private readonly audit: AuditService,
  ) {}

  /** null は «決済を使っていない環境» */
  async forStore(storeId: string): Promise<StoreAccount | null> {
    const store = await this.transaction.db.stores.findUnique({
      where: { id: storeId },
      select: { is_demo: true, store_accounts: { select: { accounts: true } } },
    });
    if (!store) return null;
    const gateway = this.gateways.forStore({ isDemo: store.is_demo });
    if (!gateway) return null;
    const row = store.store_accounts?.accounts;
    if (row && row.provider === gateway.provider) {
      const status = row.onboarding_status as PaymentAccountStatus;
      return {
        gateway,
        rowId: row.id,
        accountId: row.provider_account_id,
        status,
        // 止まった口座では、新しい予約のカードを預からない。返金は続けられる
        canCharge: row.can_charge && status === 'active',
      };
    }
    // 練習用の店は、口座を作らなくてもすぐ試せる
    return store.is_demo
      ? {
          gateway,
          rowId: null,
          accountId: PRACTICE_ACCOUNT,
          status: 'active',
          canCharge: true,
        }
      : {
          gateway,
          rowId: null,
          accountId: null,
          status: 'none',
          canCharge: false,
        };
  }

  // ---- 会社の画面 ----

  async read(organizationId: string): Promise<PaymentAccount> {
    const gateway = this.gateways.forOrganization();
    let row = await this.rowOf(organizationId, gateway.provider);
    // 決済会社の画面から戻ってきた直後は、通知より先に見に来る
    if (row && Date.now() - (row.synced_at?.getTime() ?? 0) > STALE_MS) {
      row = await this.sync(row).catch(() => row);
    }
    return this.view(organizationId, row, gateway.provider);
  }

  /** 口座を開く（もうあれば、続きから）。二度押しても 1 つしかできない */
  async open(
    organizationId: string,
    contactEmail: string | null,
  ): Promise<OnboardingLink> {
    const gateway = this.gateways.forOrganization();
    const rows = await this.rowsOf(organizationId, gateway.provider);
    const row =
      // 接続の切れた口座は続きから開けない。新しく作り直す
      rows[0] && rows[0].onboarding_status !== 'disconnected'
        ? rows[0]
        : await this.create(organizationId, contactEmail, gateway, rows.length);
    if (!env.BUSINESS_WEB_BASE_URL) {
      throw unavailable('NOT_CONFIGURED', 'BUSINESS_WEB_BASE_URL is missing');
    }
    const page = new URL('/app/org/payouts', env.BUSINESS_WEB_BASE_URL);
    const at = (state: string) => `${page.toString()}?from=${state}`;
    return askGateway(() =>
      gateway.createOnboardingLink({
        accountId: row.provider_account_id,
        returnUrl: at('done'),
        // リンクは 1 回しか開けない。読み直されたら、作り直しに戻ってくる
        refreshUrl: at('expired'),
      }),
    );
  }

  async setPayoutSchedule(
    organizationId: string,
    payoutSchedule: PayoutSchedule,
  ): Promise<PaymentAccount> {
    const gateway = this.gateways.forOrganization();
    for (let count = 0; count < MAX_TRIES; count++) {
      const row = await this.mustFind(organizationId, gateway.provider);
      await askGateway(() =>
        gateway.setPayoutSchedule(row.provider_account_id, payoutSchedule),
      );
      const isWritten = await this.transaction.run(async (tx) => {
        if (!(await this.update(tx, row, { payout_schedule: payoutSchedule })))
          return false;
        await this.audit.record(tx, {
          organizationId,
          action: 'payment_account.payout_schedule_changed',
          targetType: 'payment_account',
          targetId: row.id,
          detail: { from: row.payout_schedule, to: payoutSchedule },
        });
        return true;
      });
      if (isWritten) return this.read(organizationId);
      // 同時に別の間隔を選んだ人がいる。どちらが後に効いたか分からないので、もう一度頼んでから書く
    }
    throw unavailable('SERVICE_UNAVAILABLE', 'ROW_BUSY');
  }

  /** この口座で受け取る店を選ぶ。外した店では、新しい予約のカードを預からなくなる */
  async setStores(
    organizationId: string,
    storeIds: readonly string[],
  ): Promise<PaymentAccount> {
    const gateway = this.gateways.forOrganization();
    const row = await this.mustFind(organizationId, gateway.provider);
    await this.transaction.run(async (tx) => {
      const own = await tx.stores.findMany({
        where: { organization_id: organizationId, is_demo: false },
        select: { id: true },
      });
      const ids = own.map((store) => store.id);
      if (storeIds.some((id) => !ids.includes(id))) {
        throw notFound('STORE_NOT_FOUND');
      }
      await tx.store_accounts.deleteMany({
        where: { account_id: row.id, store_id: { notIn: [...storeIds] } },
      });
      await linkStores(tx, row.id, storeIds);
      await this.audit.record(tx, {
        organizationId,
        action: 'payment_account.stores_changed',
        targetType: 'payment_account',
        targetId: row.id,
        detail: { storeIds: [...storeIds] },
      });
    });
    return this.read(organizationId);
  }

  /** お試しのときだけ。審査の進みを画面から動かす */
  async setMockState(
    organizationId: string,
    state: AccountSnapshot['state'],
  ): Promise<PaymentAccount> {
    const gateway = this.gateways.forOrganization();
    if (gateway.provider !== 'mock') throw notFound('NOT_FOUND');
    const row = await this.mustFind(organizationId, 'mock');
    await this.gateways.fake.setAccountState(row.provider_account_id, state);
    await this.sync(row);
    return this.read(organizationId);
  }

  /** 決済会社の «いまの姿» を写す。通知・見回り・画面が使う */
  async syncByProviderId(accountId: string): Promise<void> {
    const row = await this.transaction.db.accounts.findFirst({
      where: { provider_account_id: accountId },
    });
    if (row) await this.sync(row);
  }

  /**
   * 読んでから書くまでに別の処理が直していたら、取り直してからもう一度書く
   * （停止した口座を、古い姿で «利用できる» に戻さない）。
   */
  async sync(row: accounts): Promise<accounts> {
    const { db } = this.transaction;
    for (let count = 0; count < MAX_TRIES; count++) {
      const snapshot = await this.gateways
        .of(row.provider as GatewayProvider)
        .retrieveAccount(row.provider_account_id);
      const isWritten = await this.update(
        db,
        row,
        snapshotColumns(
          snapshot,
          row.onboarding_status as PaymentAccountStatus,
        ),
      );
      row = await db.accounts.findUniqueOrThrow({ where: { id: row.id } });
      if (isWritten) return row;
    }
    throw new GatewayUnavailableError('ROW_BUSY');
  }

  /** 読んだときから誰かが直していたら false */
  private async update(
    tx: Tx,
    row: Pick<accounts, 'id' | 'lock_no'>,
    set: Prisma.accountsUpdateManyMutationInput,
  ): Promise<boolean> {
    const { count } = await tx.accounts.updateMany({
      where: { id: row.id, lock_no: row.lock_no },
      data: {
        ...set,
        updated_at: new Date(Date.now()),
        lock_no: { increment: 1 },
      },
    });
    return count === 1;
  }

  private async create(
    organizationId: string,
    contactEmail: string | null,
    gateway: PaymentGateway,
    /** これまでに作った数。二度押しでは同じ鍵、作り直しでは新しい鍵になる */
    count: number,
  ): Promise<accounts> {
    const organization =
      await this.transaction.db.organizations.findUniqueOrThrow({
        where: { id: organizationId },
        select: { name: true },
      });
    if (!contactEmail) throw conflict('PAYMENT_ACCOUNT_NOT_READY', 'no email');
    const snapshot = await askGateway(() =>
      gateway.createAccount({
        organizationId,
        displayName: organization.name,
        contactEmail,
        idempotencyKey: `account:${organizationId}:${count}`,
      }),
    );
    return this.transaction.run(async (tx) => {
      // 二度押しは、先に書いたほうを待ってから同じ行を返す
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${snapshot.id}, 0))`;
      const existing = await tx.accounts.findFirst({
        where: {
          provider: gateway.provider,
          provider_account_id: snapshot.id,
        },
      });
      if (existing) return existing;
      const row = await tx.accounts.create({
        data: {
          organization_id: organizationId,
          provider: gateway.provider,
          provider_account_id: snapshot.id,
          is_live: snapshot.isLive,
          ...snapshotColumns(snapshot, 'none'),
        },
      });
      // 開いた会社の店は、初めから全部つなぐ。分けたい会社だけが外せばよい
      const stores = await tx.stores.findMany({
        where: { organization_id: organizationId, is_demo: false },
        select: { id: true },
      });
      await linkStores(
        tx,
        row.id,
        stores.map((store) => store.id),
      );
      await this.audit.record(tx, {
        organizationId,
        action: 'payment_account.opened',
        targetType: 'payment_account',
        targetId: row.id,
      });
      return row;
    });
  }

  /** 新しい順 */
  private rowsOf(organizationId: string, provider: GatewayProvider) {
    return this.transaction.db.accounts.findMany({
      where: { organization_id: organizationId, provider },
      orderBy: { created_at: 'desc' },
    });
  }
  private async rowOf(
    organizationId: string,
    provider: GatewayProvider,
  ): Promise<accounts | null> {
    return (await this.rowsOf(organizationId, provider))[0] ?? null;
  }
  private async mustFind(organizationId: string, provider: GatewayProvider) {
    const row = await this.rowOf(organizationId, provider);
    if (!row) throw conflict('PAYMENT_ACCOUNT_NOT_READY');
    return row;
  }

  private async view(
    organizationId: string,
    row: accounts | null,
    provider: GatewayProvider,
  ): Promise<PaymentAccount> {
    const stores = await this.transaction.db.stores.findMany({
      where: {
        organization_id: organizationId,
        is_demo: false,
        status: { not: 'closed' },
      },
      select: {
        id: true,
        display_name: true,
        restaurants: { select: { name: true } },
        store_accounts: { select: { account_id: true } },
      },
      orderBy: { created_at: 'asc' },
    });
    const requirements = (row?.requirements ?? []) as string[];
    return {
      status: (row?.onboarding_status ?? 'none') as PaymentAccountStatus,
      canCharge: row?.can_charge ?? false,
      canPayout: row?.can_payout ?? false,
      missing: groupRequirements(requirements),
      dueMs: row?.requirements_due_at?.getTime() ?? null,
      payoutSchedule:
        PAYOUT_SCHEDULES.find((item) => item === row?.payout_schedule) ?? null,
      syncedMs: row?.synced_at?.getTime() ?? null,
      stores: stores.map((store) => ({
        id: store.id,
        name: store.restaurants?.name ?? store.display_name ?? '',
        isLinked: row !== null && store.store_accounts?.account_id === row.id,
      })),
      isMock: provider === 'mock',
    };
  }
}

async function linkStores(
  tx: Tx,
  accountId: string,
  storeIds: readonly string[],
): Promise<void> {
  for (const storeId of storeIds) {
    await tx.store_accounts.upsert({
      where: { store_id: storeId },
      create: { store_id: storeId, account_id: accountId },
      update: { account_id: accountId },
      select: { store_id: true },
    });
  }
}

/** 前に使えていた口座が «情報が足りない» になったら、開きかけではなく «止まっている» と見せる */
export function statusAfter(
  previous: PaymentAccountStatus,
  snapshot: Pick<AccountSnapshot, 'state'>,
): AccountSnapshot['state'] {
  const wasOpen = previous === 'active' || previous === 'restricted';
  return wasOpen && snapshot.state === 'pending'
    ? 'restricted'
    : snapshot.state;
}
const snapshotColumns = (
  snapshot: AccountSnapshot,
  previous: PaymentAccountStatus,
) => ({
  onboarding_status: statusAfter(previous, snapshot),
  can_charge: snapshot.canCharge,
  can_payout: snapshot.canPayout,
  requirements: [...snapshot.requirements],
  requirements_due_at:
    snapshot.dueMs === null ? null : new Date(snapshot.dueMs),
  synced_at: new Date(Date.now()),
  updated_at: new Date(Date.now()),
});

/** 決済会社の細かい項目の名前を、店の人が用意するもののまとまりにする */
export function groupRequirements(
  requirements: readonly string[],
): RequirementGroup[] {
  const groupOf = (name: string): RequirementGroup => {
    if (/document/.test(name)) return 'identity_document';
    if (/bank|external_account|payout|outbound/.test(name)) {
      return 'bank_account';
    }
    if (/attestation|terms|tos/.test(name)) return 'terms';
    if (/url|website|product_description|branding|support/.test(name)) {
      return 'website';
    }
    if (/individual|person|representative|owner|director/.test(name)) {
      return 'representative';
    }
    if (/business|company|mcc|registration|estimated|statement/.test(name)) {
      return 'business';
    }
    return 'other';
  };
  return [...new Set(requirements.map(groupOf))];
}
