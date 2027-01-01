import { Injectable } from '@nestjs/common';
import type {
  ItemPost,
  ItemPostCounts,
  ItemPosts,
  itemPostsInput,
} from '@shared/contracts/menus';
import type { z } from 'zod';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  notFound,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import { IS_PRIOR_AUTHOR_LINK } from '../../dish-media/menu-item-links';
import {
  IS_SAVED_DM,
  isBoundToOthersSql,
} from '../../dish-media/store-media-writes';
import { personOf } from '../media/photos.service';
import { lockActiveStore } from '../stores/store-lock';
import { assertLinked, recordLinks } from './post-links';
import { attachPost, detachPost } from './store-posts';
import {
  afterCursor,
  POSTED_BY_SOMEONE,
  VideosService,
  writeCursor,
} from './videos.service';

type Item = { id: string; dish_id: string | null };
type PostRow = { id: string; added_by_store_id: string | null; at: Date };

/**
 * #2246 料理と、お客様の投稿の関連付け（店舗の操作）。
 *
 * 【設計】候補は、料理の種類が同じこの店舗の投稿。ほかの店舗アカウント（前の運営者など）が追加した投稿は含めない。
 * 店舗が取り消せるのは、店舗が行った関連付けだけ。投稿者が選択した関連付けと、利用者の投稿の表示そのものは、
 * 店舗からは変更できない。店舗が追加した投稿は、どの料理からも外すと «店舗が追加した投稿» ではなくなる。
 */
@Injectable()
export class ItemPostsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly videos: VideosService,
    private readonly audit: AuditService,
  ) {}

  async list(
    store: StoreContext,
    itemId: string,
    { cursor, limit }: z.output<typeof itemPostsInput>,
  ): Promise<ItemPosts> {
    const db = this.transaction.db;
    const item = await this.findItem(db, store, itemId);
    if (!item.dish_id)
      return { linked: [], candidates: { items: [], nextCursor: null } };
    const ofSameKind = Prisma.sql`
      media.dish_id = ${item.dish_id}::uuid AND ${POSTED_BY_SOMEONE}`;
    const [linked, rows] = await Promise.all([
      db.$queryRaw<(PostRow & { kind: string })[]>`
        SELECT media.id, media.added_by_store_id, link.kind, link.created_at AS at
        FROM restaurant_menu_item_media link
        JOIN dish_media media ON media.id = link.dish_media_id
        WHERE link.menu_item_id = ${itemId}::uuid AND link.kind IN ('store_post', 'author_post')
          AND ${ofSameKind}
        ORDER BY link.created_at DESC, media.id DESC`,
      db.$queryRaw<PostRow[]>`
        SELECT media.id, media.added_by_store_id, date_trunc('milliseconds', media.created_at) AS at
        FROM dish_media media
        WHERE ${ofSameKind}
          AND COALESCE(media.added_by_store_id, ${store.storeId}::uuid) = ${store.storeId}::uuid
          AND NOT EXISTS (SELECT 1 FROM restaurant_menu_item_media author
            WHERE author.dish_media_id = media.id AND (author.menu_item_id = ${itemId}::uuid OR ${IS_PRIOR_AUTHOR_LINK}))
          ${afterCursor(cursor, Prisma.sql`media.created_at`, Prisma.sql`media.id`)}
        ORDER BY at DESC, media.id DESC LIMIT ${limit + 1}`,
    ]);
    const page = rows.slice(0, limit);
    const posts = await this.videos.posts(
      [...linked, ...page].map((row) => row.id),
    );
    const toPost = (row: PostRow): ItemPost[] => {
      const post = posts.get(row.id);
      // 前の運営者が追加した投稿を、現在の店舗が追加したものとして表示しない
      const isAddedByStore = row.added_by_store_id === store.storeId;
      return post ? [{ ...post, isAddedByStore }] : [];
    };
    const last = page.at(-1);
    return {
      linked: linked.flatMap((row) =>
        toPost(row).map((post) => ({
          ...post,
          linkedBy: row.kind === 'author_post' ? 'author' : 'store',
          linkedMs: row.at.getTime(),
        })),
      ),
      candidates: {
        items: page.flatMap(toPost),
        nextCursor:
          rows.length > limit && last ? writeCursor(last.at, last.id) : null,
      },
    };
  }

  /**
   * 料理の種類を変更すると残るものと、移るものの件数。規則は moveToDish（menu-media.service.ts）と同じ。
   * «食べたい» は、行がそのまま移るものだけを数える。ほかの料理やレビューで使用している行は複製し、保存した側は元の種類に残る
   */
  async counts(store: StoreContext, itemId: string): Promise<ItemPostCounts> {
    const db = this.transaction.db;
    const item = await this.findItem(db, store, itemId);
    if (!item.dish_id)
      return { guestPosts: 0, reviews: 0, addedPosts: 0, savedMedia: 0 };
    const storeId = Prisma.sql`${store.storeId}::uuid`;
    const [counts] = await db.$queryRaw<ItemPostCounts[]>`
      WITH linked AS (
        SELECT dm.id, link.kind, dm.added_by_store_id IS NOT DISTINCT FROM ${storeId} AS is_added,
          ${storeId} IN (dm.owner_store_id, dm.added_by_store_id)
            AND NOT ${isBoundToOthersSql(Prisma.sql`dm.id`, storeId, Prisma.sql`link.menu_item_id`)}
            AND ${IS_SAVED_DM} AS is_saved
        FROM restaurant_menu_item_media link JOIN dish_media dm ON dm.id = link.dish_media_id
        WHERE link.menu_item_id = ${itemId}::uuid AND dm.dish_id = ${item.dish_id}::uuid
          AND dm.deleted_at IS NULL
      ), posts AS (
        SELECT linked.is_added FROM linked JOIN dish_media media ON media.id = linked.id
        WHERE linked.kind IN ('store_post', 'author_post') AND ${POSTED_BY_SOMEONE}
      )
      SELECT (SELECT COUNT(*)::int FROM posts WHERE NOT is_added) AS "guestPosts",
        (SELECT COUNT(*)::int FROM posts WHERE is_added) AS "addedPosts",
        (SELECT COUNT(*)::int FROM linked WHERE is_saved) AS "savedMedia",
        (SELECT COUNT(*)::int FROM dish_reviews review
          WHERE review.dish_id = ${item.dish_id}::uuid AND review.deleted_at IS NULL
            AND review.created_dish_media_id IN (SELECT id FROM linked)
            AND NOT EXISTS (SELECT 1 FROM users writer
              WHERE writer.id = review.user_id AND writer.deleted_at IS NOT NULL)) AS reviews`;
    return counts;
  }

  async link(
    store: StoreContext,
    actor: ActorContext,
    itemId: string,
    dishMediaId: string,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const locked = await lockActiveStore(tx, store.storeId);
      const result = assertLinked(
        await attachPost(tx, locked, personOf(actor), itemId, dishMediaId),
      );
      await recordLinks(this.audit, tx, store, dishMediaId, result);
    });
  }

  async unlink(
    store: StoreContext,
    itemId: string,
    dishMediaId: string,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const locked = await lockActiveStore(tx, store.storeId);
      await this.findItem(tx, store, itemId);
      const unlinked = await detachPost(tx, locked, itemId, dishMediaId);
      await recordLinks(this.audit, tx, store, dishMediaId, {
        linked: [],
        unlinked,
      });
    });
  }

  private async findItem(
    tx: Tx,
    store: StoreContext,
    itemId: string,
  ): Promise<Item> {
    const item = await tx.restaurant_menu_items.findFirst({
      where: { id: itemId, owner_store_id: store.storeId, deleted_at: null },
      select: { id: true, dish_id: true },
    });
    if (!item) throw notFound('NOT_FOUND');
    return item;
  }
}
