import { Injectable } from '@nestjs/common';
import {
  type addVideoInput,
  type GuestPost,
  type GuestPostPage,
  type guestPostsInput,
  isSameAccount,
  MAX_PINNED_VIDEOS,
  MAX_STORE_VIDEOS,
  type SocialAccount,
  type StoreVideo,
  type updateVideoInput,
  type VideoList,
  type VideoMenuItem,
  type VideoPlayback,
  type VideoPreview,
} from '@shared/contracts/storeVideos';
import type { z } from 'zod';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { StorageService } from '../../../core/storage/storage.service';
import { buildDishMediaThumbnailUrl } from '../../dish-media/dish-media-thumbnail';
import {
  DishMediaImportsService,
  type ReadPost,
} from '../../dish-media-imports/dish-media-imports.service';
import { linkedRestaurant, personOf } from '../media/photos.service';
import { categoryName } from '../menus/menu-reader';
import { SocialAccountsService } from './social-accounts.service';

const MEDIA = {
  id: true,
  created_at: true,
  thumbnail_path: true,
  thumbnail_processing_status: true,
  dish_media_external_embeddings: {
    select: {
      provider: true,
      external_content_id: true,
      canonical_url: true,
      thumbnail_url: true,
      playback_status: true,
    },
  },
  dishes: {
    select: { dish_categories: { select: { labels: true, label_en: true } } },
  },
} satisfies Prisma.dish_mediaSelect;
type MediaRow = Prisma.dish_mediaGetPayload<{ select: typeof MEDIA }>;

const FEATURED = {
  dish_media_id: true,
  social_account_id: true,
  pinned_order: true,
  is_published: true,
  created_at: true,
} satisfies Prisma.restaurant_featured_mediaSelect;
type FeaturedRow = Prisma.restaurant_featured_mediaGetPayload<{
  select: typeof FEATURED;
}>;

/**
 * 客が見ている投稿（`dish_media` を `media` と呼ぶ SQL に足す条件）。
 * 料理のデータと一緒に取り込んだ写真（投稿者のいないもの）と、退会した人の投稿は入れない。
 */
export const POSTED_BY_SOMEONE = Prisma.sql`
  media.deleted_at IS NULL AND media.media_processing_status = 'completed'
  AND (media.user_id IS NOT NULL OR media.render_type = 'external_embed')
  AND NOT EXISTS (SELECT 1 FROM users poster WHERE poster.id = media.user_id AND poster.deleted_at IS NOT NULL)`;

/**
 * #2197 店のページに載せる動画・投稿と、品目との関連付け。
 *
 * 【設計】`restaurant_featured_media` の 1 行が «この投稿を店のページに載せている»。品目との関連付けは
 * その行がある投稿にだけ付けられ、外すと一緒に消える。品目にだけ残って止められない投稿を作らない。
 */
@Injectable()
export class VideosService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly importer: DishMediaImportsService,
    private readonly accounts: SocialAccountsService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
  ) {}

  async list(store: StoreContext): Promise<VideoList> {
    const db = this.transaction.db;
    const [rows, accounts, menuItems] = await Promise.all([
      db.restaurant_featured_media.findMany({
        where: { owner_store_id: store.storeId },
        orderBy: [
          { pinned_order: { sort: 'asc', nulls: 'last' } },
          { created_at: 'desc' },
          { dish_media_id: 'asc' },
        ],
        select: FEATURED,
      }),
      this.accounts.list(store),
      this.menuItems(store.storeId),
    ]);
    return {
      videos: await this.toVideos(db, store.storeId, rows),
      accounts,
      menuItems,
      canPublish: store.isVerified,
      isLinked: store.restaurantId !== null,
    };
  }

  async preview(store: StoreContext, url: string): Promise<VideoPreview> {
    linkedRestaurant(store);
    const post = await this.readPost(url);
    const { provider, externalContentId, canonicalUrl } = post.response.source;
    const { title, description, authorName, authorUrl, thumbnailUrl } =
      post.response.metadata;
    const [accounts, menuItems, added] = await Promise.all([
      this.accounts.list(store),
      this.menuItems(store.storeId),
      this.findAdded(this.transaction.db, store.storeId, post),
    ]);
    const text = squash(`${title ?? ''} ${description ?? ''}`);
    const prefilled = post.response.candidates.dishCategories.find(
      (one) => one.dishCategoryId === post.response.prefill.dishCategoryId,
    );
    return {
      provider: provider as VideoPreview['provider'],
      url: canonicalUrl ?? url,
      title: title ?? description,
      authorName,
      thumbnailUrl,
      playback: post.playback.status,
      isOfficial: officialAccount(accounts, provider, authorUrl) !== null,
      // 投稿先が答えなくても status は ok で返る。1 つも読めていなければ «確認できた» と言わない
      isConfirmed:
        externalContentId !== null &&
        (post.playback.status !== 'unknown' || Boolean(title ?? authorName)),
      dishCategory: prefilled
        ? {
            id: prefilled.dishCategoryId,
            name:
              prefilled.labels?.ja ??
              prefilled.labelEn ??
              prefilled.dishCategoryId,
          }
        : null,
      // 1 文字の品名は、文のどこにでも当たる
      suggestedItemIds: menuItems
        .filter(
          (item) =>
            squash(item.name).length >= 2 && text.includes(squash(item.name)),
        )
        .slice(0, 5)
        .map((item) => item.id),
      isAdded: added !== null,
    };
  }

  async add(
    store: StoreContext,
    actor: ActorContext,
    input: z.output<typeof addVideoInput>,
  ): Promise<StoreVideo> {
    const restaurantId = linkedRestaurant(store);
    const items = await this.findItems(
      this.transaction.db,
      store.storeId,
      input.menuItemIds,
    );
    if ('dishMediaId' in input) {
      const found = await this.transaction.db.$queryRaw<unknown[]>`
        SELECT 1 FROM dish_media media JOIN dishes dish ON dish.id = media.dish_id
        WHERE media.id = ${input.dishMediaId}::uuid AND dish.restaurant_id = ${restaurantId}::uuid
          AND ${POSTED_BY_SOMEONE}`;
      if (found.length === 0) throw notFound('NOT_FOUND');
      return this.feature(store, actor, input.dishMediaId, null, input);
    }

    const post = await this.readPost(input.url);
    const accounts = await this.accounts.list(store);
    const official = officialAccount(
      accounts,
      post.response.source.provider,
      post.response.metadata.authorUrl,
    );
    // 同じ投稿を別の料理でもう一度登録しても、店のページに 2 つ並べない
    const added = await this.findAdded(
      this.transaction.db,
      store.storeId,
      post,
    );
    if (added) return this.feature(store, actor, added, official, input);
    const dishCategoryId =
      items.find((item) => item.dishCategoryId)?.dishCategoryId ??
      input.dishCategoryId ??
      post.response.prefill.dishCategoryId;
    if (!dishCategoryId) throw unprocessable('DISH_CATEGORY_REQUIRED');
    const known = await this.transaction.db.dish_categories.count({
      where: { id: dishCategoryId },
    });
    if (known === 0) throw unprocessable('DISH_CATEGORY_REQUIRED');
    const { dishMediaId } = await this.importer.createFrom(
      post,
      { url: input.url, restaurantId, dishCategoryId },
      null,
    );
    return this.feature(store, actor, dishMediaId, official, input);
  }

  async update(
    store: StoreContext,
    actor: ActorContext,
    videoId: string,
    input: z.output<typeof updateVideoInput>,
  ): Promise<StoreVideo> {
    await this.transaction.run(async (tx) => {
      await lockVideos(tx, store.storeId);
      const before = await this.find(tx, store.storeId, videoId);
      const pinned =
        input.isPinned === undefined
          ? undefined
          : input.isPinned
            ? (before.pinned_order ?? (await this.nextPin(tx, store.storeId)))
            : null;
      await tx.restaurant_featured_media.update({
        where: keyOf(store, videoId),
        data: { is_published: input.isPublished, pinned_order: pinned },
        select: { dish_media_id: true },
      });
      if (input.menuItemIds)
        await this.linkItems(
          tx,
          store,
          actor,
          videoId,
          input.menuItemIds,
          true,
        );
      if (
        input.isPublished !== undefined &&
        input.isPublished !== before.is_published
      )
        await this.record(
          tx,
          store,
          input.isPublished ? 'video.published' : 'video.unpublished',
          videoId,
        );
    });
    return this.one(store, videoId);
  }

  /** 店のページと品目から外す。投稿そのものは消えない */
  async remove(store: StoreContext, videoId: string): Promise<void> {
    await this.transaction.run(async (tx) => {
      await lockVideos(tx, store.storeId);
      await this.find(tx, store.storeId, videoId);
      await tx.restaurant_featured_media.delete({
        where: keyOf(store, videoId),
      });
      await tx.restaurant_menu_item_media.deleteMany({
        where: itemLinksOf(store.storeId, [videoId]),
      });
      await this.record(tx, store, 'video.removed', videoId);
    });
  }

  async guestPosts(
    store: StoreContext,
    { cursor, limit }: z.output<typeof guestPostsInput>,
  ): Promise<GuestPostPage> {
    if (!store.restaurantId) return { items: [], nextCursor: null };
    const rows = await this.transaction.db.$queryRaw<
      { id: string; at: Date }[]
    >`
      SELECT media.id, date_trunc('milliseconds', media.created_at) AS at
      FROM dish_media media JOIN dishes dish ON dish.id = media.dish_id
      WHERE dish.restaurant_id = ${store.restaurantId}::uuid AND ${POSTED_BY_SOMEONE}
        AND NOT EXISTS (SELECT 1 FROM restaurant_featured_media featured
          WHERE featured.dish_media_id = media.id AND featured.owner_store_id = ${store.storeId}::uuid)
        ${afterCursor(cursor, Prisma.sql`media.created_at`, Prisma.sql`media.id`)}
      ORDER BY at DESC, media.id DESC LIMIT ${limit + 1}`;
    const page = rows.slice(0, limit);
    const posts = await this.posts(page.map((row) => row.id));
    const last = page.at(-1);
    return {
      items: page.flatMap((row) => posts.get(row.id) ?? []),
      nextCursor:
        rows.length > limit && last ? writeCursor(last.at, last.id) : null,
    };
  }

  async posts(ids: readonly string[]): Promise<Map<string, GuestPost>> {
    const rows = await this.transaction.db.dish_media.findMany({
      where: { id: { in: [...ids] }, deleted_at: null },
      select: MEDIA,
    });
    return new Map(rows.map((row) => [row.id, this.toPost(row)]));
  }

  private toPost(row: MediaRow): GuestPost {
    const embed = row.dish_media_external_embeddings;
    const { dish_categories: category } = row.dishes;
    return {
      id: row.id,
      provider: (embed?.provider ?? null) as GuestPost['provider'],
      url: embed?.canonical_url ?? null,
      thumbnailUrl:
        buildDishMediaThumbnailUrl(this.storage, row) ??
        embed?.thumbnail_url ??
        null,
      dishName: category ? categoryName(category) : null,
      playback: embed
        ? (embed.playback_status as VideoPlayback)
        : ('playable' as const),
      addedMs: row.created_at.getTime(),
    };
  }

  private async readPost(url: string): Promise<ReadPost> {
    const post = await this.importer.read(url);
    const { status, reason } = post.response;
    if (status === 'unsupported')
      throw unprocessable('VIDEO_NOT_SUPPORTED', reason ?? undefined, {
        reason,
      });
    if (status === 'unavailable') throw unprocessable('VIDEO_UNAVAILABLE');
    return post;
  }

  private async feature(
    store: StoreContext,
    actor: ActorContext,
    dishMediaId: string,
    account: SocialAccount | null,
    input: { menuItemIds: readonly string[] },
  ): Promise<StoreVideo> {
    const restaurantId = linkedRestaurant(store);
    await this.transaction.run(async (tx) => {
      await lockVideos(tx, store.storeId);
      const count = await tx.restaurant_featured_media.count({
        where: {
          owner_store_id: store.storeId,
          dish_media_id: { not: dishMediaId },
        },
      });
      if (count >= MAX_STORE_VIDEOS)
        throw unprocessable('TOO_MANY_ROWS', 'too many videos', {
          max: MAX_STORE_VIDEOS,
        });
      const inserted = await tx.restaurant_featured_media.createMany({
        data: {
          owner_store_id: store.storeId,
          dish_media_id: dishMediaId,
          restaurant_id: restaurantId,
          social_account_id: account?.id ?? null,
          is_published: true,
          added_by: personOf(actor),
        },
        skipDuplicates: true,
      });
      // アカウントを確認した後に、同じ投稿をもう一度登録した
      if (inserted.count === 0 && account)
        await tx.restaurant_featured_media.update({
          where: keyOf(store, dishMediaId),
          data: { social_account_id: account.id },
          select: { dish_media_id: true },
        });
      await this.linkItems(
        tx,
        store,
        actor,
        dishMediaId,
        input.menuItemIds,
        false,
      );
      if (inserted.count > 0)
        await this.record(tx, store, 'video.added', dishMediaId);
    });
    return this.one(store, dishMediaId);
  }

  private async linkItems(
    tx: Tx,
    store: StoreContext,
    actor: ActorContext,
    dishMediaId: string,
    itemIds: readonly string[],
    isReplacing: boolean,
  ): Promise<void> {
    await this.findItems(tx, store.storeId, itemIds);
    if (isReplacing)
      await tx.restaurant_menu_item_media.deleteMany({
        where: {
          ...itemLinksOf(store.storeId, [dishMediaId]),
          menu_item_id: { notIn: [...itemIds] },
        },
      });
    await tx.restaurant_menu_item_media.createMany({
      data: itemIds.map((id) => ({
        menu_item_id: id,
        dish_media_id: dishMediaId,
        linked_by: personOf(actor),
      })),
      skipDuplicates: true,
    });
  }

  private async one(store: StoreContext, videoId: string): Promise<StoreVideo> {
    const db = this.transaction.db;
    const row = await this.find(db, store.storeId, videoId);
    const [video] = await this.toVideos(db, store.storeId, [row]);
    if (!video) throw notFound('NOT_FOUND');
    return video;
  }

  private async find(
    tx: Tx,
    storeId: string,
    videoId: string,
  ): Promise<FeaturedRow> {
    const row = await tx.restaurant_featured_media.findFirst({
      where: { owner_store_id: storeId, dish_media_id: videoId },
      select: FEATURED,
    });
    if (!row) throw notFound('NOT_FOUND');
    return row;
  }

  /** この投稿を、もう店のページに載せていれば、その ID */
  private async findAdded(
    tx: Tx,
    storeId: string,
    { response }: ReadPost,
  ): Promise<string | null> {
    const { provider, externalContentId } = response.source;
    if (!provider || !externalContentId) return null;
    const row = await tx.restaurant_featured_media.findFirst({
      where: {
        owner_store_id: storeId,
        dish_media: {
          is: {
            deleted_at: null,
            dish_media_external_embeddings: {
              is: { provider, external_content_id: externalContentId },
            },
          },
        },
      },
      select: { dish_media_id: true },
    });
    return row?.dish_media_id ?? null;
  }

  private async findItems(
    tx: Tx,
    storeId: string,
    ids: readonly string[],
  ): Promise<{ id: string; dishCategoryId: string | null }[]> {
    if (ids.length === 0) return [];
    const rows = await tx.restaurant_menu_items.findMany({
      where: {
        id: { in: [...ids] },
        deleted_at: null,
        restaurant_menus: { is: { owner_store_id: storeId, deleted_at: null } },
      },
      select: { id: true, dish_category_id: true },
    });
    if (rows.length !== ids.length) throw notFound('NOT_FOUND');
    return rows.map((row) => ({
      id: row.id,
      dishCategoryId: row.dish_category_id,
    }));
  }

  private async menuItems(storeId: string): Promise<VideoMenuItem[]> {
    const rows = await this.transaction.db.restaurant_menu_items.findMany({
      where: {
        deleted_at: null,
        restaurant_menus: { is: { owner_store_id: storeId, deleted_at: null } },
      },
      orderBy: [
        { restaurant_menus: { sort_order: 'asc' } },
        { sort_order: 'asc' },
        { id: 'asc' },
      ],
      select: {
        id: true,
        name: true,
        dish_category_id: true,
        restaurant_menus: { select: { name: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      menuName: row.restaurant_menus.name,
      dishCategoryId: row.dish_category_id,
    }));
  }

  private async toVideos(
    tx: Tx,
    storeId: string,
    rows: readonly FeaturedRow[],
  ): Promise<StoreVideo[]> {
    const ids = rows.map((row) => row.dish_media_id);
    const [posts, links] = await Promise.all([
      this.posts(ids),
      tx.restaurant_menu_item_media.findMany({
        where: itemLinksOf(storeId, ids),
        orderBy: [{ created_at: 'asc' }, { menu_item_id: 'asc' }],
        select: { menu_item_id: true, dish_media_id: true },
      }),
    ]);
    return rows.flatMap((row) => {
      const post = posts.get(row.dish_media_id);
      if (!post) return [];
      return {
        ...post,
        isOfficial: row.social_account_id !== null,
        isPublished: row.is_published,
        isPinned: row.pinned_order !== null,
        menuItemIds: links
          .filter((link) => link.dish_media_id === row.dish_media_id)
          .map((link) => link.menu_item_id),
        addedMs: row.created_at.getTime(),
      };
    });
  }

  private async nextPin(tx: Tx, storeId: string): Promise<number> {
    const rows = await tx.restaurant_featured_media.findMany({
      where: { owner_store_id: storeId, pinned_order: { not: null } },
      select: { pinned_order: true },
    });
    const used = new Set(rows.map((row) => row.pinned_order));
    for (let order = 0; order < MAX_PINNED_VIDEOS; order += 1)
      if (!used.has(order)) return order;
    throw unprocessable('TOO_MANY_ROWS', 'too many pinned', {
      max: MAX_PINNED_VIDEOS,
    });
  }

  private record = (
    tx: Tx,
    store: StoreContext,
    action: string,
    targetId: string,
  ) =>
    this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'video',
      targetId,
    });
}

const lockVideos = (tx: Tx, storeId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`videos:${storeId}`}, 0))`;

const keyOf = (store: StoreContext, videoId: string) => ({
  owner_store_id_dish_media_id: {
    owner_store_id: store.storeId,
    dish_media_id: videoId,
  },
});

/** 同じ投稿を、別の店舗が自分の品目に付けていることがある。必ずこの店舗の品目に絞る */
const itemLinksOf = (
  storeId: string,
  dishMediaIds: readonly string[],
): Prisma.restaurant_menu_item_mediaWhereInput => ({
  dish_media_id: { in: [...dishMediaIds] },
  restaurant_menu_items: {
    is: {
      deleted_at: null,
      restaurant_menus: { is: { owner_store_id: storeId, deleted_at: null } },
    },
  },
});

const officialAccount = (
  accounts: readonly SocialAccount[],
  provider: string | null,
  authorUrl: string | null,
): SocialAccount | null =>
  accounts.find(
    (account) =>
      account.isConfirmed &&
      account.platform === provider &&
      isSameAccount(account, authorUrl),
  ) ?? null;

const squash = (text: string) =>
  text.normalize('NFKC').replace(/\s+/g, '').toLowerCase();

export const writeCursor = (at: Date, id: string): string =>
  `${at.getTime()}_${id}`;
/**
 * 続きの条件。DB の時刻はミリ秒より細かいので、cursor と同じ細かさに切ってから比べる
 * （切らないと、同じミリ秒の行が抜ける）。読めない cursor は、先頭からにする。
 */
export function afterCursor(
  cursor: string | undefined,
  at: Prisma.Sql,
  id: Prisma.Sql,
): Prisma.Sql {
  const [, ms, lastId] =
    /^(\d{1,15})_([0-9a-f-]{36})$/.exec(cursor ?? '') ?? [];
  return lastId
    ? Prisma.sql`AND (date_trunc('milliseconds', ${at}), ${id}) < (${new Date(Number(ms))}::timestamptz, ${lastId}::uuid)`
    : Prisma.empty;
}
