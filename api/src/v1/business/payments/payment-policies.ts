import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  PolicyInput,
  PolicyList,
  PolicyVersionInput,
  ReservationPolicy,
} from '@shared/contracts/payments';
import {
  buildTerms,
  type CancellationTerms,
  type PolicyKind,
  tiersFromJson,
  tiersToJson,
} from '@shared/domain/cancellationFee';
import {
  ANY_BOOKING,
  checkRule,
  choosePolicy,
  conditionsFromJson,
  conditionsToJson,
} from '@shared/domain/paymentPolicy';
import {
  Prisma,
  type reservation_policies,
} from '../../../../../shared/prisma/client';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { PaymentAccounts } from './payment-accounts';
import { MIN_CHARGE_MINOR } from './settlement';

export const DEFAULT_CURRENCY = 'JPY';

/** 予約 1 件に当たった決まりと、その予約での額 */
export type ChosenPolicy = {
  policy: ReservationPolicy;
  /** 率を掛ける元の額が無い・0 円なら null（カードは求めない） */
  terms: CancellationTerms | null;
};
export type PolicyTarget = {
  storeId: string;
  serviceDate: string;
  partySize: number;
  courses: readonly {
    courseId: string | null;
    quantity: number;
    unitAmount: number | null;
    currency?: string;
  }[];
};

/**
 * #2197 店の «カードの決まり»。
 *
 * 【設計】直すたびに新しい版の行を足し、古い版は消さない。受けた予約は、同意した版を指したまま変わらない。
 */
@Injectable()
export class PaymentPolicies {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly accounts: PaymentAccounts,
    private readonly audit: AuditService,
  ) {}

  async list(storeId: string): Promise<PolicyList> {
    const { db } = this.transaction;
    const [items, store, account, courses] = await Promise.all([
      this.active(db, storeId),
      db.stores.findUniqueOrThrow({
        where: { id: storeId },
        select: {
          display_name: true,
          restaurants: { select: { name: true } },
        },
      }),
      this.accounts.forStore(storeId),
      db.courses.findMany({
        where: { store_id: storeId, is_active: true },
        select: { id: true, name: true, price_amount: true },
        orderBy: [{ sort_order: 'asc' }, { name: 'asc' }],
      }),
    ]);
    return {
      items,
      courses: courses.map((course) => ({
        id: course.id,
        name: course.name,
        priceMinor:
          course.price_amount === null ? null : Number(course.price_amount),
      })),
      storeName: store.restaurants?.name ?? store.display_name ?? '',
      currency: DEFAULT_CURRENCY,
      account: {
        status: account?.status ?? 'none',
        canCharge: account?.canCharge ?? false,
      },
      isMock: account?.gateway.provider === 'mock',
    };
  }

  /** 新しい決まりは一番上に置く。広い決まりの下に足すと、当たらないまま気づかれない */
  async create(store: StoreContext, input: PolicyInput): Promise<PolicyList> {
    assertValid(input);
    const { storeId } = store;
    await this.transaction.run(async (tx) => {
      await lockPolicies(tx, storeId);
      const [first] = await this.active(tx, storeId);
      await this.publish(tx, store, input, {
        policyKey: randomUUID(),
        version: 1,
        priority: (first ? await priorityOf(tx, first.id) : 0) - 1,
      });
    });
    return this.list(storeId);
  }

  async addVersion(
    store: StoreContext,
    policyKey: string,
    { baseVersion, ...input }: PolicyVersionInput,
  ): Promise<PolicyList> {
    assertValid(input);
    const { storeId } = store;
    await this.transaction.run(async (tx) => {
      await lockPolicies(tx, storeId);
      const current = await tx.reservation_policies.findFirst({
        where: { store_id: storeId, policy_key: policyKey, is_active: true },
      });
      if (!current) throw notFound('NOT_FOUND');
      if (current.version !== baseVersion) throw conflict('EDITED_BY_OTHERS');
      await tx.reservation_policies.update({
        where: { id: current.id },
        data: { is_active: false, updated_at: new Date(Date.now()) },
        select: { id: true },
      });
      await this.publish(tx, store, input, {
        policyKey,
        version: current.version + 1,
        priority: current.priority,
      });
    });
    return this.list(storeId);
  }

  /** 使うのをやめる。もう受けた予約の決まりは変わらない */
  async stop(store: StoreContext, policyKey: string): Promise<PolicyList> {
    const { storeId } = store;
    await this.transaction.run(async (tx) => {
      await lockPolicies(tx, storeId);
      const { count } = await tx.reservation_policies.updateMany({
        where: { store_id: storeId, policy_key: policyKey, is_active: true },
        data: { is_active: false, updated_at: new Date(Date.now()) },
      });
      if (count === 0) throw notFound('NOT_FOUND');
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId,
        action: 'payment_policy.stopped',
        targetType: 'payment_policy',
        targetId: policyKey,
      });
    });
    return this.list(storeId);
  }

  async reorder(
    store: StoreContext,
    policyKeys: readonly string[],
  ): Promise<PolicyList> {
    const { storeId } = store;
    await this.transaction.run(async (tx) => {
      await lockPolicies(tx, storeId);
      const items = await this.active(tx, storeId);
      const isSameSet =
        items.length === policyKeys.length &&
        items.every((item) => policyKeys.includes(item.policyKey));
      if (!isSameSet) throw conflict('EDITED_BY_OTHERS');
      for (const [priority, policyKey] of policyKeys.entries()) {
        await tx.reservation_policies.updateMany({
          where: { store_id: storeId, policy_key: policyKey, is_active: true },
          data: { priority, updated_at: new Date(Date.now()) },
        });
      }
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId,
        action: 'payment_policy.reordered',
        targetType: 'store',
        targetId: storeId,
      });
    });
    return this.list(storeId);
  }

  /** この予約に当たる決まり。無ければ null */
  async choose(
    target: PolicyTarget,
    tx: Tx = this.transaction.db,
  ): Promise<ChosenPolicy | null> {
    const items = await this.active(tx, target.storeId);
    const policy = choosePolicy(
      items.map((item, priority) => ({ ...item, priority })),
      {
        serviceDate: target.serviceDate,
        partySize: target.partySize,
        courseIds: target.courses.flatMap((line) =>
          line.courseId ? [line.courseId] : [],
        ),
      },
    );
    if (!policy) return null;
    const total = target.courses.reduce(
      (sum, line) => sum + line.quantity * (line.unitAmount ?? 0),
      0,
    );
    const terms = buildTerms(policy, {
      partySize: target.partySize,
      courseTotalMinor: total > 0 ? total : null,
      currency: target.courses[0]?.currency ?? DEFAULT_CURRENCY,
    });
    return { policy, terms: terms && isWorthCard(terms) ? terms : null };
  }

  private async active(tx: Tx, storeId: string): Promise<ReservationPolicy[]> {
    const rows = await tx.reservation_policies.findMany({
      where: { store_id: storeId, is_active: true },
      orderBy: [{ priority: 'asc' }, { created_at: 'asc' }],
    });
    return rows.map(toPolicy);
  }

  private async publish(
    tx: Tx,
    store: StoreContext,
    input: PolicyInput,
    place: { policyKey: string; version: number; priority: number },
  ): Promise<void> {
    const now = new Date(Date.now());
    const row = await tx.reservation_policies.create({
      data: {
        store_id: store.storeId,
        policy_key: place.policyKey,
        version: place.version,
        priority: place.priority,
        name: input.name,
        kind: input.kind,
        conditions: conditionsToJson(input.conditions),
        amount_minor: input.amountMinor,
        amount_per: input.amountPer,
        cancel_tiers: tiersToJson(input.tiers),
        no_show_rate_bp: input.noShowRateBp,
        average_spend_minor: input.averageSpendMinor,
        basis_note: input.basisNote,
        auto_charge_after_hours: input.autoChargeAfterHours,
        published_at: now,
      },
      select: { id: true },
    });
    await this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action: 'payment_policy.published',
      targetType: 'payment_policy',
      targetId: row.id,
      detail: {
        version: place.version,
        kind: input.kind,
        noShowRateBp: input.noShowRateBp,
        amountMinor: input.amountMinor,
        averageSpendMinor: input.averageSpendMinor,
        tiers: tiersToJson(input.tiers),
      },
    });
  }
}

/** 決済会社の最低額に届かない前払い・どうやっても 0 円の決まりでは、カードを求めない */
const isWorthCard = (terms: CancellationTerms) =>
  terms.kind === 'card_guarantee'
    ? terms.maxFeeMinor >= MIN_CHARGE_MINOR
    : terms.baseMinor >= MIN_CHARGE_MINOR;

function assertValid(input: PolicyInput): void {
  const problems = checkRule(input, input.conditions);
  if (problems.length > 0) {
    throw unprocessable('PAYMENT_POLICY_INVALID', undefined, { problems });
  }
}

/** 同じ店の決まりを 2 人が同時に直しても、版と順番が崩れないように並べる */
const lockPolicies = (tx: Tx, storeId: string) =>
  tx.$executeRaw(
    Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`payment_policies:${storeId}`}, 0))`,
  );
const priorityOf = async (tx: Tx, id: string) =>
  (
    await tx.reservation_policies.findUniqueOrThrow({
      where: { id },
      select: { priority: true },
    })
  ).priority;

export function toPolicy(row: reservation_policies): ReservationPolicy {
  const number = (value: bigint | null) =>
    value === null ? null : Number(value);
  return {
    id: row.id,
    policyKey: row.policy_key,
    version: row.version,
    publishedMs: (row.published_at ?? row.created_at).getTime(),
    name: row.name,
    kind: row.kind as PolicyKind,
    conditions: conditionsFromJson(row.conditions) ?? {
      ...ANY_BOOKING,
      // 読めない条件の決まりを、全部の予約に当てない
      minParty: Number.MAX_SAFE_INTEGER,
    },
    amountMinor: number(row.amount_minor),
    amountPer: row.amount_per as PolicyInput['amountPer'],
    tiers: tiersFromJson(row.cancel_tiers) ?? [],
    noShowRateBp: row.no_show_rate_bp,
    averageSpendMinor: number(row.average_spend_minor),
    basisNote: row.basis_note,
    autoChargeAfterHours: row.auto_charge_after_hours,
  } as ReservationPolicy;
}
