import { Injectable } from '@nestjs/common';
import type { PublicReply } from '@shared/contracts/menus';
import type {
  flagInput,
  replyInput,
  StoreReply,
  Voice,
  VoiceKind,
  VoicePage,
  voicesInput,
  VoiceSummary,
} from '@shared/contracts/voices';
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
import { ContentReportsService } from '../../content-reports/content-reports.service';
import { linkedRestaurant, personOf } from '../media/photos.service';
import { categoryName } from '../menus/menu-reader';
import {
  afterCursor,
  POSTED_BY_SOMEONE,
  VideosService,
  writeCursor,
} from './videos.service';

type Target = { kind: VoiceKind; id: string };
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
  reply_is_published: boolean | null;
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

/** #2197 口コミ・投稿への返信と通報。店舗が消す手段は持たせない */
@Injectable()
export class VoicesService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly videos: VideosService,
    private readonly contentReports: ContentReportsService,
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
        where: { store_id: store.storeId, store_answer: null },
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
        reply.body AS reply_body, reply.is_published AS reply_is_published,
        reply.updated_at AS reply_updated_at, reply.lock_no AS reply_lock_no,
        EXISTS (SELECT 1 FROM business.audit_logs log WHERE log.store_id = ${store.storeId}::uuid
          AND log.action = ${FLAGGED} AND log.target_id = voice.id::text) AS is_flagged
      FROM (${voicesOf(store.restaurantId)}) voice
      JOIN dish_categories category ON category.id = voice.category_id
      LEFT JOIN users writer ON writer.id = voice.user_id
      LEFT JOIN restaurant_replies reply ON reply.owner_store_id = ${store.storeId}::uuid
        AND ((voice.kind = 'review' AND reply.dish_review_id = voice.id)
          OR (voice.kind = 'post' AND reply.dish_media_id = voice.id))
      WHERE true
        ${input.kind ? Prisma.sql`AND voice.kind = ${input.kind}` : Prisma.empty}
        ${input.unanswered ? Prisma.sql`AND reply.id IS NULL` : Prisma.empty}
        ${input.maxRating ? Prisma.sql`AND voice.rating <= ${input.maxRating}` : Prisma.empty}
        ${afterCursor(input.cursor, Prisma.sql`voice.created_at`, Prisma.sql`voice.id`)}
      ORDER BY at DESC, voice.id DESC LIMIT ${input.limit + 1}`;
    const page = rows.slice(0, input.limit);
    const posts = await this.videos.posts(
      page.flatMap((row) => row.media_id ?? []),
    );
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
                  isPublished: row.reply_is_published === true,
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

  async reply(
    store: StoreContext,
    actor: ActorContext,
    target: Target,
    { body, lockNo }: z.output<typeof replyInput>,
  ): Promise<StoreReply> {
    const restaurantId = linkedRestaurant(store);
    return this.transaction.run(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`reply:${store.storeId}:${target.id}`}, 0))`;
      await this.assertVoice(tx, restaurantId, target);
      const where = { owner_store_id: store.storeId, ...columnOf(target) };
      const before = await tx.restaurant_replies.findFirst({ where });
      // 開いている間に、ほかの人が返信を書いたか直した
      if (before ? before.lock_no !== lockNo : lockNo !== undefined)
        throw conflict('EDITED_BY_OTHERS');
      const row = before
        ? await tx.restaurant_replies.update({
            where: { id: before.id },
            data: {
              body,
              is_published: true,
              written_by: personOf(actor),
              updated_at: new Date(),
              lock_no: { increment: 1 },
            },
          })
        : await tx.restaurant_replies.create({
            data: {
              ...where,
              restaurant_id: restaurantId,
              body,
              is_published: true,
              written_by: personOf(actor),
            },
          });
      await this.record(tx, store, 'reply.published', target);
      return {
        body: row.body,
        isPublished: row.is_published,
        updatedMs: row.updated_at.getTime(),
        lockNo: row.lock_no,
      };
    });
  }

  async removeReply(store: StoreContext, target: Target): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { count } = await tx.restaurant_replies.deleteMany({
        where: { owner_store_id: store.storeId, ...columnOf(target) },
      });
      if (count === 0) throw notFound('NOT_FOUND');
      await this.record(tx, store, 'reply.deleted', target);
    });
  }

  /** 運営に確認を依頼する。受け付けても表示は変わらない */
  async flag(
    store: StoreContext,
    actor: ActorContext,
    target: Target,
    { reason, detail }: z.output<typeof flagInput>,
  ): Promise<void> {
    await this.assertVoice(
      this.transaction.db,
      linkedRestaurant(store),
      target,
    );
    await this.contentReports.create(
      {
        targetType: target.kind === 'review' ? 'dish_reviews' : 'dish_media',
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
    const [store, rows] = await Promise.all([
      this.transaction.db.stores.findUniqueOrThrow({
        where: { id: storeId },
        select: { display_name: true },
      }),
      this.transaction.db.restaurant_replies.findMany({
        where: { owner_store_id: storeId, is_published: true },
        orderBy: { created_at: 'desc' },
        take: MAX_PUBLIC_REPLIES,
        include: { restaurants: { select: { name: true } } },
      }),
    ]);
    return rows.map((row) => ({
      target: row.dish_review_id
        ? { type: 'dish_reviews', id: row.dish_review_id }
        : { type: 'dish_media', id: row.dish_media_id as string },
      storeName: store.display_name ?? row.restaurants.name,
      body: row.body,
      repliedMs: row.created_at.getTime(),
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

const columnOf = ({ kind, id }: Target) =>
  kind === 'review' ? { dish_review_id: id } : { dish_media_id: id };
