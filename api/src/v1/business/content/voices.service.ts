import { Injectable } from '@nestjs/common';
import type { pageInput } from '@shared/contracts/common';
import type { PublicReply } from '@shared/contracts/menus';
import type {
  commentReplyInput,
  flagInput,
  FlagKind,
  replyInput,
  StoreReply,
  Voice,
  VoiceComment,
  VoiceCommentPage,
  VoiceKind,
  VoicePage,
  voicesInput,
  VoiceSummary,
} from '@shared/contracts/voices';
import type { ContentReportTargetType } from '@shared/v1/constants/contentReports';
import type { z } from 'zod';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import { RemoteConfigService } from '../../../core/remote-config/remote-config.service';
import { ContentReportsService } from '../../content-reports/content-reports.service';
import {
  type CommentRow,
  IS_KEPT_COMMENT,
  IS_SHOWN_COMMENT,
  readComments,
} from '../../review-comments/shown-comments';
import { StoreCommentNoticesService } from '../../review-comments/store-comment-notices.service';
import { linkedRestaurant, personOf } from '../media/photos.service';
import { categoryName } from '../menus/menu-reader';
import { lockActiveStore, lockOperator } from '../stores/store-lock';
import { STORE_NAME, storeNameOf } from '../stores/store-name';
import {
  afterCursor,
  POSTED_BY_SOMEONE,
  VideosService,
  writeCursor,
} from './videos.service';

type Target = { kind: FlagKind; id: string };
type VoiceRow = {
  kind: VoiceKind;
  id: string;
  media_id: string | null;
  at: Date;
  comment: string | null;
  rating: number | null;
  author_name: string | null;
  labels: Prisma.JsonValue;
  label_en: string;
  reply_body: string | null;
  reply_updated_at: Date | null;
  reply_lock_no: number | null;
  is_flagged: boolean;
};

const FLAGGED = 'voice.flagged';
const MAX_PUBLIC_REPLIES = 500;

/**
 * この店の口コミ（`review`）と投稿（`post`）を 1 つの並びにしたもの。
 *
 * 【設計】
 * - なに食べよの利用者が書いたものだけを入れる。ほかのサイトから取り込んだ口コミに返信しても、
 *   書いた本人には届かない。
 * - SNS から取り込んだ投稿（利用者のいない `dish_media`。店舗が自分で掲載したものを含む）も入れない。
 * - 写真を付けた口コミは 1 件。写真の方を別の投稿として並べない。
 */
const voicesOf = (restaurantId: string) => Prisma.sql`
  SELECT 'review' AS kind, review.id, review.created_dish_media_id AS media_id, review.created_at,
    review.comment, review.rating::int AS rating, review.user_id, dish.category_id
  FROM dish_reviews review JOIN dishes dish ON dish.id = review.dish_id
  WHERE dish.restaurant_id = ${restaurantId}::uuid AND review.deleted_at IS NULL AND review.user_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM users writer WHERE writer.id = review.user_id AND writer.deleted_at IS NOT NULL)
  UNION ALL
  SELECT 'post', media.id, media.id, media.created_at, NULL, NULL, media.user_id, dish.category_id
  FROM dish_media media JOIN dishes dish ON dish.id = media.dish_id
  WHERE dish.restaurant_id = ${restaurantId}::uuid AND ${POSTED_BY_SOMEONE} AND media.user_id IS NOT NULL
    AND NOT EXISTS (SELECT 1 FROM dish_reviews review
      WHERE review.created_dish_media_id = media.id AND review.deleted_at IS NULL AND review.user_id IS NOT NULL)`;

/**
 * #2197 / #2377 口コミ・投稿・コメントの一覧と、口コミへの返信、通報。利用者が書いたものを、店舗が消す手段は持たせない
 *
 * 【設計】返信は dish_review_comments に、店舗の名義で保存する。写真・動画の投稿には返信できない（番号 24）
 */
@Injectable()
export class VoicesService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly videos: VideosService,
    private readonly contentReports: ContentReportsService,
    private readonly notices: StoreCommentNoticesService,
    private readonly remoteConfig: RemoteConfigService,
    private readonly audit: AuditService,
  ) {}

  async summary(store: StoreContext): Promise<VoiceSummary> {
    const base = {
      canPublish: store.isVerified,
      isLinked: store.restaurantId !== null,
    };
    if (!store.restaurantId)
      return {
        ...base,
        reviewCount: 0,
        averageRating: null,
        postCount: 0,
        openReportCount: 0,
      };
    const [[row], openReportCount] = await Promise.all([
      this.transaction.db.$queryRaw<
        { reviews: number; average: number | null; posts: number }[]
      >`
        SELECT count(*) FILTER (WHERE kind = 'review')::int AS reviews,
          count(*) FILTER (WHERE kind = 'post')::int AS posts,
          round(avg(rating), 1)::float AS average
        FROM (${voicesOf(store.restaurantId)}) voice`,
      this.transaction.db.restaurant_reports.count({
        where: {
          store_id: store.storeId,
          status: 'pending',
          store_answer: null,
        },
      }),
    ]);
    return {
      ...base,
      reviewCount: row.reviews,
      averageRating: row.average,
      postCount: row.posts,
      openReportCount,
    };
  }

  async list(
    store: StoreContext,
    input: z.output<typeof voicesInput>,
  ): Promise<VoicePage> {
    if (!store.restaurantId) return { items: [], nextCursor: null };
    const rows = await this.transaction.db.$queryRaw<VoiceRow[]>`
      SELECT voice.kind, voice.id, voice.media_id, date_trunc('milliseconds', voice.created_at) AS at,
        voice.comment, voice.rating, writer.display_name AS author_name, category.labels, category.label_en,
        reply.body AS reply_body, reply.updated_at AS reply_updated_at, reply.lock_no AS reply_lock_no,
        EXISTS (SELECT 1 FROM business.audit_logs log WHERE log.store_id = ${store.storeId}::uuid
          AND log.action = ${FLAGGED} AND log.target_id = voice.id::text) AS is_flagged
      FROM (${voicesOf(store.restaurantId)}) voice
      JOIN dish_categories category ON category.id = voice.category_id
      LEFT JOIN users writer ON writer.id = voice.user_id
      LEFT JOIN dish_review_comments reply ON reply.owner_store_id = ${store.storeId}::uuid
        AND reply.dish_review_id = voice.id AND reply.parent_comment_id IS NULL AND reply.deleted_at IS NULL
      WHERE true
        ${input.kind ? Prisma.sql`AND voice.kind = ${input.kind}` : Prisma.empty}
        ${input.unanswered ? Prisma.sql`AND voice.kind = 'review' AND reply.id IS NULL` : Prisma.empty}
        ${input.maxRating ? Prisma.sql`AND voice.rating <= ${input.maxRating}` : Prisma.empty}
        ${afterCursor(input.cursor, Prisma.sql`voice.created_at`, Prisma.sql`voice.id`)}
      ORDER BY at DESC, voice.id DESC LIMIT ${input.limit + 1}`;
    const page = rows.slice(0, input.limit);
    const [posts, isPublished] = await Promise.all([
      this.videos.posts(page.flatMap((row) => row.media_id ?? [])),
      this.areRepliesShown(store.storeId),
    ]);
    const last = page.at(-1);
    return {
      items: page.map((row): Voice => {
        const post = row.media_id ? posts.get(row.media_id) : undefined;
        return {
          id: row.id,
          kind: row.kind,
          dishName: categoryName(row),
          authorName: row.author_name,
          rating: row.rating,
          comment: row.comment || null,
          thumbnailUrl: post?.thumbnailUrl ?? null,
          url: post?.url ?? null,
          createdMs: row.at.getTime(),
          reply:
            row.reply_body === null
              ? null
              : {
                  body: row.reply_body,
                  isPublished,
                  updatedMs: row.reply_updated_at?.getTime() ?? 0,
                  lockNo: row.reply_lock_no ?? 0,
                },
          isFlagged: row.is_flagged,
        };
      }),
      nextCursor:
        rows.length > input.limit && last
          ? writeCursor(last.at, last.id)
          : null,
    };
  }

  /** 口コミへの返信。1 件の口コミに 1 件とし、2 回目からは書き直しにする */
  async reply(
    store: StoreContext,
    actor: ActorContext,
    reviewId: string,
    { body, lockNo }: z.output<typeof replyInput>,
  ): Promise<StoreReply> {
    const { row, isNew } = await this.transaction.run(async (tx) => {
      const { restaurantId } = await lockOperator(
        tx,
        store.storeId,
        store.restaurantId,
      );
      await this.assertVoice(tx, restaurantId, {
        kind: 'review',
        id: reviewId,
      });
      const where = directReply(store.storeId, reviewId);
      const before = await tx.dish_review_comments.findFirst({ where });
      // 同じ人の送信し直しは、1 回目の結果を返す
      if (before?.body === body && before.written_by === personOf(actor))
        return { row: before, isNew: false };
      // 開いている間に、ほかの人が返信を書いたか直した
      if (before ? before.lock_no !== lockNo : lockNo !== undefined)
        throw conflict('EDITED_BY_OTHERS');
      const row = before
        ? await tx.dish_review_comments.update({
            where: { id: before.id },
            data: {
              body,
              written_by: personOf(actor),
              updated_at: new Date(),
              lock_no: { increment: 1 },
            },
          })
        : await tx.dish_review_comments.create({
            data: {
              dish_review_id: reviewId,
              owner_store_id: store.storeId,
              body,
              written_by: personOf(actor),
            },
          });
      if (!before) await this.notices.enqueue(tx, store.storeId, row.id);
      await this.record(tx, store, 'reply.published', {
        kind: 'review',
        id: reviewId,
      });
      return { row, isNew: !before };
    });
    if (isNew) this.notices.kick();
    return {
      body: row.body,
      isPublished: await this.areRepliesShown(store.storeId),
      updatedMs: row.updated_at.getTime(),
      lockNo: row.lock_no,
    };
  }

  async removeReply(store: StoreContext, reviewId: string): Promise<void> {
    await this.remove(store, directReply(store.storeId, reviewId), {
      kind: 'review',
      id: reviewId,
    });
  }

  /** 口コミに付いた、利用者のコメントと、この店舗の返信。前の運営者の返信は含まない */
  async comments(
    store: StoreContext,
    reviewId: string,
    { cursor, limit }: z.output<typeof pageInput>,
  ): Promise<VoiceCommentPage> {
    const { db } = this.transaction;
    await this.assertVoice(db, linkedRestaurant(store), {
      kind: 'review',
      id: reviewId,
    });
    const { rows, nextCursor } = await readComments(
      db,
      reviewId,
      isShownToStore(store.storeId),
      { cursor, limit },
    );
    return { items: await this.toVoiceComments(store, rows), nextCursor };
  }

  /** 利用者のコメントへの返信。件数は制限しない */
  async replyToComment(
    store: StoreContext,
    actor: ActorContext,
    commentId: string,
    { id, body }: z.output<typeof commentReplyInput>,
  ): Promise<VoiceComment> {
    const { row, isNew } = await this.transaction.run(async (tx) => {
      const { restaurantId } = await lockOperator(
        tx,
        store.storeId,
        store.restaurantId,
      );
      const reviewId = await this.findCommented(tx, restaurantId, commentId);
      // 同じ ID の送信し直しは、1 回目の結果を返す
      const { count } = await tx.dish_review_comments.createMany({
        data: {
          id,
          dish_review_id: reviewId,
          owner_store_id: store.storeId,
          parent_comment_id: commentId,
          body,
          written_by: personOf(actor),
        },
        skipDuplicates: true,
      });
      const { rows } = await readComments(
        tx,
        reviewId,
        isShownToStore(store.storeId),
        { limit: 1, only: id },
      );
      const row = rows.at(0);
      if (
        row?.owner_store_id !== store.storeId ||
        row.parent_comment_id !== commentId ||
        row.body !== body
      )
        throw conflict('EDITED_BY_OTHERS');
      if (count > 0) {
        await this.notices.enqueue(tx, store.storeId, id);
        await this.record(tx, store, 'reply.published', {
          kind: 'comment',
          id,
        });
      }
      return { row, isNew: count > 0 };
    });
    if (isNew) this.notices.kick();
    const [comment] = await this.toVoiceComments(store, [row]);
    return comment;
  }

  /** この店舗の返信だけを削除できる。利用者のコメントは、削除せずに通報する */
  async removeComment(store: StoreContext, id: string): Promise<void> {
    await this.remove(store, { id }, { kind: 'comment', id });
  }

  /** 運営に確認を依頼する。受け付けても表示は変わらない */
  async flag(
    store: StoreContext,
    actor: ActorContext,
    target: Target,
    { reason, detail }: z.output<typeof flagInput>,
  ): Promise<void> {
    const { db } = this.transaction;
    const restaurantId = linkedRestaurant(store);
    if (target.kind === 'comment')
      await this.findCommented(db, restaurantId, target.id);
    else await this.assertVoice(db, restaurantId, target);
    await this.contentReports.create(
      {
        targetType: REPORTED_TABLE[target.kind],
        targetId: target.id,
        reasonCode: reason,
        reasonText: detail,
      },
      personOf(actor),
    );
    await this.transaction.run((tx) =>
      this.record(tx, store, FLAGGED, target, { reason }),
    );
  }

  /** 一般向けの店のページに出す返信 */
  async published(storeId: string): Promise<PublicReply[]> {
    if (!(await this.remoteConfig.areReviewCommentsPublic())) return [];
    const { db } = this.transaction;
    const [store, rows] = await Promise.all([
      db.stores.findUniqueOrThrow({
        where: { id: storeId },
        select: STORE_NAME,
      }),
      db.$queryRaw<{ review_id: string; body: string; created_at: Date }[]>`
        SELECT comment.dish_review_id AS review_id, comment.body, comment.created_at
        FROM dish_review_comments comment
        WHERE comment.owner_store_id = ${storeId}::uuid AND comment.parent_comment_id IS NULL AND ${IS_SHOWN_COMMENT}
        ORDER BY comment.created_at DESC, comment.id LIMIT ${MAX_PUBLIC_REPLIES}`,
    ]);
    return rows.map((row) => ({
      target: { type: 'dish_reviews', id: row.review_id },
      storeName: storeNameOf(store),
      body: row.body,
      repliedMs: row.created_at.getTime(),
    }));
  }

  /** この店舗の返信を、お客様に表示しているか */
  private async areRepliesShown(storeId: string): Promise<boolean> {
    if (!(await this.remoteConfig.areReviewCommentsPublic())) return false;
    const pages = await this.transaction.db.restaurant_profiles.count({
      where: { owner_store_id: storeId, is_published: true },
    });
    return pages > 0;
  }

  /** 論理削除にする。返信先が削除されたことを、残りの返信に表示するため */
  private async remove(
    store: StoreContext,
    where: Prisma.dish_review_commentsWhereInput,
    target: Target,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      await lockActiveStore(tx, store.storeId);
      const now = new Date();
      const { count } = await tx.dish_review_comments.updateMany({
        where: { ...where, owner_store_id: store.storeId, deleted_at: null },
        data: { deleted_at: now, updated_at: now, lock_no: { increment: 1 } },
      });
      if (count === 0) throw notFound('NOT_FOUND');
      await this.record(tx, store, 'reply.deleted', target);
    });
  }

  /** この店の口コミに付いた、利用者のコメントであることを確かめ、口コミの ID を返す */
  private async findCommented(
    tx: Tx,
    restaurantId: string,
    commentId: string,
  ): Promise<string> {
    const [found] = await tx.$queryRaw<{ review_id: string }[]>`
      SELECT comment.dish_review_id AS review_id
      FROM dish_review_comments comment JOIN (${voicesOf(restaurantId)}) voice ON voice.id = comment.dish_review_id
      WHERE comment.id = ${commentId}::uuid AND comment.user_id IS NOT NULL AND ${IS_KEPT_COMMENT}`;
    if (!found) throw notFound('NOT_FOUND');
    return found.review_id;
  }

  private async toVoiceComments(
    store: StoreContext,
    rows: readonly CommentRow[],
  ): Promise<VoiceComment[]> {
    const { db } = this.transaction;
    const [writers, flags] = await Promise.all([
      db.users.findMany({
        where: { id: { in: rows.flatMap((row) => row.user_id ?? []) } },
        select: { id: true, display_name: true },
      }),
      db.audit_logs.findMany({
        where: {
          store_id: store.storeId,
          action: FLAGGED,
          target_id: { in: rows.map((row) => row.id) },
        },
        select: { target_id: true },
      }),
    ]);
    const names = new Map(writers.map((user) => [user.id, user.display_name]));
    const flagged = new Set(flags.map((log) => log.target_id));
    return rows.map((row) => ({
      id: row.id,
      replyToId: row.parent_comment_id,
      isStore: row.owner_store_id !== null,
      authorName: names.get(row.user_id ?? '') ?? null,
      body: row.body,
      createdMs: row.created_at.getTime(),
      isFlagged: flagged.has(row.id),
    }));
  }

  private async assertVoice(
    tx: Tx,
    restaurantId: string,
    { kind, id }: Target,
  ): Promise<void> {
    const found = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM (${voicesOf(restaurantId)}) voice WHERE voice.kind = ${kind} AND voice.id = ${id}::uuid`;
    if (found.length === 0) throw notFound('NOT_FOUND');
  }

  private record = (
    tx: Tx,
    store: StoreContext,
    action: string,
    target: Target,
    detail: Record<string, string> = {},
  ) =>
    this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: target.kind,
      targetId: target.id,
      detail,
    });
}

/** 口コミへの直接の返信。コメントへの返信を含まない */
const directReply = (storeId: string, reviewId: string) => ({
  owner_store_id: storeId,
  dish_review_id: reviewId,
  parent_comment_id: null,
  deleted_at: null,
});

/** 店舗の画面に表示するコメント。ページが非公開の間も、自分の返信を表示する */
const isShownToStore = (storeId: string) => Prisma.sql`
  ${IS_KEPT_COMMENT} AND (comment.owner_store_id IS NULL OR comment.owner_store_id = ${storeId}::uuid)`;

const REPORTED_TABLE = {
  review: 'dish_reviews',
  post: 'dish_media',
  comment: 'dish_review_comments',
} as const satisfies Record<FlagKind, ContentReportTargetType>;
