import { Injectable } from '@nestjs/common';
import type {
  AdminCampaign,
  AdminCampaignDetail,
  AdminCampaignList,
  adminCampaignListInput,
  campaignReviewInput,
} from '@shared/contracts/ads';
import { demandsIn } from '@shared/domain/ads/campaign';
import type { z } from 'zod';
import type { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type Tx,
} from '../../../core/business';
import { decodeCursor, encodeCursor } from '../guests/guest-search';
import { personOf } from '../media/photos.service';
import { AdsMoney } from './ads-money';
import {
  COUNT_POSTS,
  dateOf,
  readFocusItems,
  readPostMedia,
  settlesAt,
  toSummary,
} from './campaign-rows';
import { RewardNoticesService } from './reward-notices.service';
import {
  type SettledCampaign,
  SettlementsService,
} from './settlements.service';

const INCLUDE = {
  ...COUNT_POSTS,
  rule_versions: true,
  settlements: { select: { confirmed_at: true } },
  stores: {
    select: {
      display_name: true,
      timezone: true,
      organization_id: true,
      organizations: { select: { name: true } },
    },
  },
  restaurants: { select: { name: true } },
} satisfies Prisma.campaignsInclude;
type Row = Prisma.campaignsGetPayload<{ include: typeof INCLUDE }>;

const toAdmin = (row: Row): AdminCampaign => ({
  ...toSummary(row, row.stores.timezone),
  storeName: row.stores.display_name ?? row.restaurants.name,
  organizationName: row.stores.organizations.name,
  submittedMs: row.updated_at.getTime(),
});

/** #2197 運営が、募集を審査し、不正な成果を除き、精算を確定する */
@Injectable()
export class AdsReviewService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
    private readonly settlements: SettlementsService,
    private readonly money: AdsMoney,
    private readonly notices: RewardNoticesService,
  ) {}

  async list(
    input: z.output<typeof adminCampaignListInput>,
  ): Promise<AdminCampaignList> {
    const cursor = decodeCursor(input.cursor);
    // 状態を選んだときは作業の順（古いものから）、すべてを見るときは新しいものから並べる
    const order = input.status ? 'asc' : 'desc';
    const after = <T>(value: T) =>
      input.status ? { gt: value } : { lt: value };
    const rows = await this.transaction.db.campaigns.findMany({
      where: {
        ...(input.status && { status: { in: input.status } }),
        // 店舗が審査へ出していない募集は、運営に見せない
        NOT: [{ status: 'draft' }, { status: 'canceled', reviewed_at: null }],
        ...(cursor && {
          OR: [
            { updated_at: after(new Date(cursor[0])) },
            { updated_at: new Date(cursor[0]), id: after(cursor[1]) },
          ],
        }),
      },
      orderBy: [{ updated_at: order }, { id: order }],
      take: input.limit + 1,
      include: INCLUDE,
    });
    const items = rows.slice(0, input.limit).map(toAdmin);
    const last = items.at(-1);
    return {
      items,
      nextCursor:
        rows.length > input.limit && last
          ? encodeCursor([last.submittedMs, last.id])
          : null,
      money: this.money.mode,
    };
  }

  async read(id: string): Promise<AdminCampaignDetail> {
    const { db } = this.transaction;
    const row = await db.campaigns.findUnique({
      where: { id },
      include: INCLUDE,
    });
    if (!row || row.status === 'draft') throw notFound('NOT_FOUND');
    const [{ result, outcomes }, focusItems] = await Promise.all([
      this.settlements.preview(db, row),
      readFocusItems(db, row.focus_menu_item_ids),
    ]);
    // 確定した報酬は、投稿が削除された後も内訳を確認できるようにする
    const posts = await readPostMedia(
      db,
      outcomes.map(({ postId }) => postId),
      { isDeletedIncluded: true },
    );
    const nameOf = (postId: string) => posts.get(postId)?.dishName ?? '';
    return {
      ...toAdmin(row),
      message: row.message,
      focusItems,
      demands: demandsIn(`${row.title}\n${row.message ?? ''}`),
      reviewNote: row.review_note,
      postCount: row._count.campaign_posts,
      outcomes: outcomes.map(({ id, kind, postId, atMs, reason }) => ({
        id,
        kind,
        dishMediaId: postId,
        dishName: nameOf(postId),
        atMs,
        reason,
        isRemovedByOperator: reason === 'operator',
      })),
      settlesOn: dateOf(settlesAt(row, row.rule_versions), row.stores.timezone),
      preview: {
        poolMinor: result.poolMinor,
        distributedMinor: result.distributedMinor,
        refundMinor: result.refundMinor,
        posts: result.posts.map(({ postId, points, amountMinor }) => ({
          dishMediaId: postId,
          dishName: nameOf(postId),
          points,
          amountMinor,
        })),
      },
      confirmedMs: row.settlements?.confirmed_at?.getTime() ?? null,
    };
  }

  async review(
    id: string,
    { lockNo, isApproved, note }: z.output<typeof campaignReviewInput>,
    actor: ActorContext,
  ): Promise<AdminCampaignDetail> {
    await this.transaction.run(async (tx) => {
      const row = await this.settlements.lock(tx, id);
      if (row.status !== 'in_review') throw conflict('CAMPAIGN_NOT_IN_STATE');
      if (row.lock_no !== lockNo) throw conflict('EDITED_BY_OTHERS');
      const now = new Date();
      await tx.campaigns.update({
        where: { id },
        data: {
          status: isApproved ? 'awaiting_payment' : 'rejected',
          review_note: note,
          reviewed_by: personOf(actor),
          reviewed_at: now,
          updated_at: now,
          lock_no: { increment: 1 },
        },
        select: { id: true },
      });
      await this.record(
        tx,
        row,
        isApproved ? 'campaign.approved' : 'campaign.rejected',
      );
    });
    return this.read(id);
  }

  /** 成果を 1 件、不正として除く。確定した後なら、その分の報酬を取り消して店舗へ返す */
  async setOutcome(
    id: string,
    outcomeId: string,
    isRemoved: boolean,
  ): Promise<AdminCampaignDetail> {
    await this.transaction.run(async (tx) => {
      const row = await this.settlements.lock(tx, id);
      const isSettled = row.status === 'settled';
      // 確定した後に戻すと、返金した額が足りなくなる
      if (!COUNTING.has(row.status) && !(isSettled && isRemoved)) {
        throw conflict('CAMPAIGN_NOT_IN_STATE');
      }
      const { outcomes } = await this.settlements.preview(tx, row);
      const outcome = outcomes.find((item) => item.id === outcomeId);
      if (!outcome) throw notFound('NOT_FOUND');
      if ((outcome.reason === 'operator') === isRemoved) return;
      // 規則で既に除かれているものは、運営の判断を足しても変わらない
      if (isRemoved && outcome.reason !== null) {
        throw conflict('CAMPAIGN_NOT_IN_STATE');
      }
      await tx.outcome_events.update({
        where: { id: outcomeId },
        data: { invalid_reason: isRemoved ? 'operator' : null },
        select: { id: true },
      });
      await this.record(
        tx,
        row,
        isRemoved ? 'campaign.outcome_removed' : 'campaign.outcome_restored',
        { outcomeId },
      );
      if (!isSettled) return;
      const isNoticed = await this.settlements.reverse(tx, row, {
        outcomeId,
        postId: outcome.postId,
      });
      if (isNoticed) await this.record(tx, row, 'campaign.adjusted');
    });
    this.notices.send();
    return this.read(id);
  }

  async settle(id: string, actor: ActorContext): Promise<AdminCampaignDetail> {
    await this.transaction.run(async (tx) => {
      const row = await this.settlements.lock(tx, id);
      await this.settlements.confirm(tx, row, personOf(actor));
      await this.record(tx, row, 'campaign.settled');
    });
    this.notices.send();
    return this.read(id);
  }

  private async record(
    tx: Tx,
    row: SettledCampaign,
    action: string,
    detail?: Record<string, string>,
  ): Promise<void> {
    const store = await tx.stores.findUniqueOrThrow({
      where: { id: row.store_id },
      select: { organization_id: true },
    });
    await this.audit.record(tx, {
      organizationId: store.organization_id,
      storeId: row.store_id,
      action,
      targetType: 'campaign',
      targetId: row.id,
      ...(detail && { detail }),
    });
  }
}

const COUNTING = new Set(['active', 'paused', 'ended', 'settling']);
