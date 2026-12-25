import { Injectable } from '@nestjs/common';
import {
  type MyRewards,
  type OpenCampaignList,
  REWARD_TERMS_VERSION,
  type RestaurantCampaign,
  type RewardAccountState,
  type rewardAccountInput,
  type RewardItem,
  type RewardPayout,
} from '@shared/contracts/ads';
import { payoutDate, payoutSplit } from '@shared/domain/ads/payout';
import type { z } from 'zod';
import { Prisma } from '../../../../../shared/prisma/client';
import { BusinessTransaction, conflict, type Tx } from '../../../core/business';
import { hasBusinessStores } from '../../restaurants/managed-store';
import { fromDateColumn } from '../stores/store-values';
import { AdsMoney } from './ads-money';
import { readOutcomes } from './campaign-outcomes';
import {
  isCoveredByPayout,
  lastDateOf,
  readFocusItems,
  readRule,
  toRewardTerms,
} from './campaign-rows';
import { countKinds } from './campaigns.service';

const CURRENCY = 'JPY';
const MAX_CAMPAIGNS = 50;
const MAX_ITEMS = 50;

/** #2197 投稿者に見せる募集と、自分の報酬。振込先の口座は、振込の会社が決まるまで受け取らない */
@Injectable()
export class CreatorsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly money: AdsMoney,
  ) {}

  /** 募集中のもの。並び順は終了日の近い順だけで、広告原資の額では変えない */
  async open(restaurantId?: string): Promise<OpenCampaignList> {
    const { db } = this.transaction;
    if (!(await hasBusinessStores(db))) return { items: [] };
    const now = new Date();
    const rows = await db.campaigns.findMany({
      where: {
        status: 'active',
        starts_at: { lte: now },
        ends_at: { gt: now },
        stores: { status: 'active' },
        ...(restaurantId && { restaurant_id: restaurantId }),
      },
      orderBy: [{ ends_at: 'asc' }, { id: 'asc' }],
      take: MAX_CAMPAIGNS,
      include: {
        restaurants: { select: { name: true } },
        stores: { select: { timezone: true } },
      },
    });
    const focus = await readFocusItems(
      db,
      rows.flatMap((row) => row.focus_menu_item_ids),
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        restaurantId: row.restaurant_id,
        restaurantName: row.restaurants.name,
        title: row.title,
        message: row.message,
        focusItems: focus
          .filter(({ id }) => row.focus_menu_item_ids.includes(id))
          .map(({ name }) => name),
        endsOn: lastDateOf(row.ends_at, row.stores.timezone),
        budgetMinor: Number(row.budget_minor),
        currency: row.currency,
      })),
    };
  }

  /**
   * 投稿の画面で案内する募集。店舗の関係者は報酬の対象外だが、投稿に «PR» と表示されるので案内する
   *（post-disclosures.ts と同じ条件）
   */
  async ofRestaurant(
    restaurantId: string,
    userId: string,
  ): Promise<RestaurantCampaign> {
    const {
      items: [campaign],
    } = await this.open(restaurantId);
    if (!campaign)
      return { campaign: null, account: 'none', isStoreMember: false };
    const { db } = this.transaction;
    const [account, memberships] = await Promise.all([
      this.account(userId),
      db.members.count({
        where: {
          user_id: userId,
          status: 'active',
          organizations: {
            stores: { some: { campaigns: { some: { id: campaign.id } } } },
          },
        },
      }),
    ]);
    return {
      campaign,
      account: stateOf(account),
      isStoreMember: memberships > 0,
    };
  }

  private account(userId: string) {
    return this.transaction.db.creator_accounts.findUnique({
      where: { user_id: userId },
      select: { status: true, terms_version: true },
    });
  }

  async register(
    userId: string,
    input: z.output<typeof rewardAccountInput>,
  ): Promise<MyRewards> {
    await this.transaction.run(async (tx) => {
      const found = await tx.creator_accounts.findUnique({
        where: { user_id: userId },
        select: {
          status: true,
          terms_version: true,
          provider_account_id: true,
        },
      });
      // 停止は、本人の登録し直しでは解けない
      if (found?.status === 'suspended')
        throw conflict('CAMPAIGN_NOT_IN_STATE');
      // 送り直し。条件が変わった後の登録は、同意の版と日時を記録し直す
      if (stateOf(found) === 'active') return;
      const providerAccountId =
        found?.provider_account_id ??
        this.money.registerCreator()?.accountId ??
        null;
      const values = {
        is_adult_confirmed: input.isAdult,
        resident_country: input.residentCountry,
        terms_version: input.termsVersion,
        terms_agreed_at: new Date(),
        status: providerAccountId ? 'active' : 'incomplete',
        provider_account_id: providerAccountId,
        updated_at: new Date(),
      };
      await tx.creator_accounts.upsert({
        where: { user_id: userId },
        create: { user_id: userId, ...values },
        update: values,
      });
    });
    return this.rewards(userId);
  }

  async rewards(userId: string): Promise<MyRewards> {
    const { db } = this.transaction;
    const now = new Date();
    if (!(await hasBusinessStores(db))) return this.empty();
    const [account, rule, [sums], open, items, payouts] = await Promise.all([
      this.account(userId),
      readRule(db),
      db.$queryRaw<{ unpaidMinor: number; rows: number }[]>`
        SELECT COALESCE(sum(led.amount_minor), 0)::double precision AS "unpaidMinor", count(*)::int AS rows
        FROM ads.reward_ledger led WHERE led.creator_user_id = ${userId}::uuid AND led.currency = ${CURRENCY}`,
      db.campaigns.count({ where: { status: 'active' } }),
      this.items(db, userId),
      db.payout_items.findMany({
        where: { creator_user_id: userId },
        orderBy: { payout_batches: { period_start: 'desc' } },
        take: 12,
        include: { payout_batches: { select: { period_start: true } } },
      }),
    ]);
    const terms = rule && toRewardTerms(rule);
    const pending = payouts.find(({ status }) => status === 'pending');
    const split =
      terms && stateOf(account) === 'active'
        ? payoutSplit(sums.unpaidMinor, terms)
        : null;
    return {
      ...this.empty(),
      isAvailable: open > 0 || account !== null || sums.rows > 0,
      account: stateOf(account),
      unpaidMinor: sums.unpaidMinor,
      nextPayout: pending
        ? {
            grossMinor: Number(pending.gross_minor),
            feeMinor: Number(pending.fee_minor),
            netMinor: Number(pending.net_minor),
          }
        : split && { grossMinor: sums.unpaidMinor, ...split },
      nextPayoutOn:
        terms &&
        payoutDate(
          now,
          terms.payoutDay,
          pending && fromDateColumn(pending.payout_batches.period_start),
        ),
      terms,
      items,
      payouts: payouts.map((row) => ({
        periodStart: fromDateColumn(row.payout_batches.period_start),
        grossMinor: Number(row.gross_minor),
        feeMinor: Number(row.fee_minor),
        taxMinor: Number(row.withheld_tax_minor),
        netMinor: Number(row.net_minor),
        status: row.status as RewardPayout['status'],
      })),
    };
  }

  private empty(): MyRewards {
    return {
      isAvailable: false,
      money: this.money.mode,
      account: 'none',
      currency: CURRENCY,
      unpaidMinor: 0,
      nextPayout: null,
      nextPayoutOn: null,
      terms: null,
      items: [],
      payouts: [],
    };
  }

  private async items(db: Tx, userId: string): Promise<RewardItem[]> {
    const rows = await db.$queryRaw<
      (Omit<RewardItem, 'counts' | 'state' | 'amountMinor' | 'endsOn'> & {
        endsAt: Date;
        timeZone: string;
        isSettled: boolean;
        amountMinor: number;
        isPaid: boolean;
      })[]
    >`
      SELECT cam.id AS "campaignId", rst.name AS "restaurantName", pst.dish_media_id AS "dishMediaId",
        COALESCE(cat.labels ->> 'ja', cat.label_en) AS "dishName", cam.ends_at AS "endsAt", sto.timezone AS "timeZone",
        cam.status = 'settled' AS "isSettled", COALESCE(led.amount, 0)::double precision AS "amountMinor",
        ${isCoveredByPayout({
          creatorUserId: Prisma.sql`pst.creator_user_id`,
          confirmedAt: Prisma.sql`led.confirmed_at`,
        })} AS "isPaid"
      FROM ads.campaign_posts pst
      JOIN ads.campaigns cam ON cam.id = pst.campaign_id
      JOIN business.stores sto ON sto.id = cam.store_id
      JOIN restaurants rst ON rst.id = cam.restaurant_id
      JOIN dish_media med ON med.id = pst.dish_media_id
      JOIN dishes dsh ON dsh.id = med.dish_id
      JOIN dish_categories cat ON cat.id = dsh.category_id
      LEFT JOIN LATERAL (
        SELECT sum(lin.amount_minor) AS amount, min(lin.created_at) AS confirmed_at FROM ads.reward_ledger lin
        WHERE lin.campaign_id = cam.id AND lin.dish_media_id = pst.dish_media_id AND lin.kind IN ('confirmed', 'reversed')
      ) led ON true
      WHERE pst.creator_user_id = ${userId}::uuid AND NOT pst.is_opted_out
        AND (med.deleted_at IS NULL OR led.amount IS NOT NULL)
      ORDER BY pst.created_at DESC, pst.dish_media_id LIMIT ${MAX_ITEMS}`;
    const outcomes = await readOutcomes(db, [
      ...new Set(rows.map(({ campaignId }) => campaignId)),
    ]);
    return rows.map(
      ({ endsAt, timeZone, isSettled, isPaid, amountMinor, ...row }) => ({
        ...row,
        endsOn: lastDateOf(endsAt, timeZone),
        state: !isSettled
          ? 'running'
          : amountMinor <= 0
            ? 'none'
            : isPaid
              ? 'paid'
              : 'confirmed',
        counts: countKinds(
          (outcomes.get(row.campaignId) ?? []).filter(
            ({ postId }) => postId === row.dishMediaId,
          ),
        ),
        amountMinor: isSettled ? amountMinor : null,
      }),
    );
  }
}

/** 規約が変わったら、同意し直すまで «手続き中» に見せる */
function stateOf(
  account: { status: string; terms_version: string | null } | null,
): RewardAccountState {
  if (!account) return 'none';
  if (account.status === 'suspended') return 'suspended';
  return account.status === 'active' &&
    account.terms_version === REWARD_TERMS_VERSION
    ? 'active'
    : 'incomplete';
}
