import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  type addVideoInput,
  type GuestPost,
  type GuestPostPage,
  type guestPostsInput,
  MAX_STORE_VIDEOS,
  type StoreVideo,
  type updateVideoInput,
  type VideoDraftReason,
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
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { OutboxDispatcher } from '../../../core/ledger';
import { StorageService } from '../../../core/storage/storage.service';
import {
  DishMediaImportsService,
  type ReadPost,
} from '../../dish-media-imports/dish-media-imports.service';
import { buildDishMediaThumbnailUrl } from '../../dish-media/dish-media-thumbnail';
import { linkByStore, unlinkByStore } from '../../dish-media/menu-item-links';
import {
  isStoppedPost,
  releaseAddedPosts,
} from '../../dish-media/store-media-writes';
import { linkedRestaurant, personOf } from '../media/photos.service';
import {
  categoryName,
  MENU_ORDER,
  unsectionedFirst,
} from '../menus/menu-reader';
import { lockActiveStore, type LockedStore } from '../stores/store-lock';
import { assertLinked, categoryMismatch, recordLinks } from './post-links';
import { SocialAccountsService } from './social-accounts.service';
import {
  addDraftPosts,
  dropDraftPost,
  dropDrafts,
  lockRelatedPosts,
  publishDraftPosts,
  readDraftPosts,
  registerPost,
  type ResolvedDraft,
  resolveDrafts,
} from './store-posts';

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
    select: {
      category_id: true,
      dish_categories: { select: { labels: true, label_en: true } },
    },
  },
} satisfies Prisma.dish_mediaSelect;
type MediaRow = Prisma.dish_mediaGetPayload<{ select: typeof MEDIA }>;

/**
 * お客様に表示している投稿（`dish_media` を `media` と呼ぶ SQL に加える条件）。
 * 料理のデータと一緒に取り込んだ写真（投稿者のいないもの）と、退会した人の投稿は入れない。
 */
export const POSTED_BY_SOMEONE = Prisma.sql`
  media.deleted_at IS NULL AND media.media_processing_status = 'completed'
  AND (media.user_id IS NOT NULL OR media.render_type = 'external_embed')
  AND NOT EXISTS (SELECT 1 FROM users poster WHERE poster.id = media.user_id AND poster.deleted_at IS NOT NULL)`;

type Item = { id: string; dishCategoryId: string | null };
/** 同じ投稿・同じ料理の種類の下書き。登録済みの投稿（1 行 = 投稿 × 料理の種類）と同じ単位にまとめる */
type DraftVideo = {
  id: string;
  drafts: ResolvedDraft[];
  categoryId: string | null;
  reason: VideoDraftReason;
};

/**
 * #2197 / #2377 店舗が追加する SNS の投稿。
 *
 * 【設計】
 * - 登録した投稿は `dish_media.added_by_store_id`、運営者ではない間の投稿は店舗の下書きに置く（store-posts.ts）。
 *   一覧・変更・取り外しは、どちらも同じ操作で扱う。
 * - お客様が先に登録し、表示している投稿を店舗が追加した場合は、登録元を変えない。選択した料理との関連付けだけを加える。
 *   一覧には、店舗が料理を付けたお客様の投稿（isGuestPost）として返す。
 * - 料理との関連付けの規則は、メニューの画面（item-posts.service.ts）と同じ関数を使う。
 */
@Injectable()
export class VideosService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly importer: DishMediaImportsService,
    private readonly accounts: SocialAccountsService,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly dispatcher: OutboxDispatcher,
  ) {}

  async list(store: StoreContext): Promise<VideoList> {
    const db = this.transaction.db;
    const [rows, guestPostIds, drafts, accounts, menuItems] = await Promise.all(
      [
        db.dish_media.findMany({
          where: { added_by_store_id: store.storeId, deleted_at: null },
          orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
          select: { id: true },
        }),
        this.linkedGuestPostIds(store.storeId),
        this.draftVideos(db, store),
        this.accounts.list(store),
        this.menuItems(store.storeId),
      ],
    );
    return {
      videos: [
        ...(await this.toVideos(db, store.storeId, [
          ...rows.map((row) => row.id),
          ...guestPostIds,
        ])),
        ...(await this.toDraftVideos(db, drafts)),
      ],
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
    const { title, description, authorName, thumbnailUrl } =
      post.response.metadata;
    const [menuItems, isAdded] = await Promise.all([
      this.menuItems(store.storeId),
      this.hasPost(this.transaction.db, store.storeId, post),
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
      // 1 文字の料理名は、文章のどこにでも一致する
      suggestedItemIds: menuItems
        .filter(
          (item) =>
            squash(item.name).length >= 2 && text.includes(squash(item.name)),
        )
        .slice(0, 5)
        .map((item) => item.id),
      isAdded,
    };
  }

  /** 投稿を追加する。運営者ではない店舗では、下書きに保存する */
  async add(
    store: StoreContext,
    actor: ActorContext,
    input: z.output<typeof addVideoInput>,
  ): Promise<StoreVideo> {
    linkedRestaurant(store);
    // 投稿先への問い合わせは数秒かかる。トランザクションの外で行う
    const read = await this.readPost(input.url);
    const { provider, externalContentId, canonicalUrl } = read.response.source;
    if (!provider || !externalContentId || !canonicalUrl)
      throw unprocessable('VIDEO_NOT_SUPPORTED');
    const post = { provider, id: externalContentId, url: canonicalUrl };
    const { video, registeredId } = await this.transaction.run(async (tx) => {
      const { locked, restaurantId } = await lockPostsOf(tx, store, [post.id]);
      if (
        await isStoppedPost(tx, restaurantId, { provider, externalContentId })
      )
        throw unprocessable('VIDEO_NOT_SUPPORTED', 'stopped', {
          reason: 'stopped',
        });
      // 料理は、鍵を取った後に読む。同時に削除された料理に付けない
      const items = await this.findItems(tx, store.storeId, input.menuItemIds);
      const categoryId = await this.categoryFor(
        tx,
        items,
        input.dishCategoryId ?? read.response.prefill.dishCategoryId,
      );
      const personId = personOf(actor);
      if (!locked.isOperator) {
        const isAdded = await addDraftPosts(
          tx,
          store.storeId,
          items.length > 0
            ? items.map((item) => ({ ...post, item: item.id }))
            : [{ ...post, category: categoryId }],
        );
        await publishDraftPosts(tx, locked, personId);
        if (isAdded) {
          await this.assertRoom(tx, store);
          await this.record(tx, store, 'video.added', {
            provider,
            isDraft: true,
          });
        }
        const drafts = await this.draftVideos(tx, store);
        const [video] = await this.toDraftVideos(
          tx,
          drafts.filter(
            (one) => one.categoryId === categoryId && isDraftOf(one, post),
          ),
        );
        return { video, registeredId: null };
      }
      const { dishMediaId, isAdded } = await registerPost(
        tx,
        { storeId: store.storeId, restaurantId, personId },
        post,
        { categoryId, itemId: null },
      );
      await this.importer.writeDetails(tx, dishMediaId, read);
      if (items.length > 0) {
        const linked = assertLinked(
          await linkByStore(
            tx,
            { storeId: store.storeId, personId },
            dishMediaId,
            items.map((item) => item.id),
          ),
        );
        await recordLinks(this.audit, tx, store, dishMediaId, linked);
      }
      // 登録できずに下書きに残っていた、同じ投稿のほかの料理の分を登録する
      await publishDraftPosts(tx, locked, personId);
      if (isAdded) {
        await this.assertRoom(tx, store);
        await this.record(tx, store, 'video.added', { provider }, dishMediaId);
      }
      const [video] = await this.toVideos(tx, store.storeId, [dishMediaId]);
      return { video, registeredId: dishMediaId };
    });
    if (registeredId) {
      await this.importer.copyThumbnail(registeredId, read);
      this.dispatcher.kick();
    }
    if (!video) throw notFound('NOT_FOUND');
    return video;
  }

  /** 関連付ける料理を入れ替える。どの料理からも外れて、店舗が追加した投稿ではなくなった場合は null */
  async update(
    store: StoreContext,
    actor: ActorContext,
    videoId: string,
    { menuItemIds }: z.output<typeof updateVideoInput>,
  ): Promise<StoreVideo | null> {
    const personId = personOf(actor);
    const video = await this.transaction.run(async (tx) => {
      const { locked, target, draft } = await this.lockVideo(
        tx,
        store,
        videoId,
      );
      if (draft) {
        const items = await this.findItems(tx, store.storeId, menuItemIds);
        const next =
          items.length > 0
            ? await this.redraft(tx, draft, items)
            : draft.drafts.flatMap(({ post }) => ('item' in post ? [] : post));
        await this.dropDraftVideo(tx, store, draft);
        await addDraftPosts(tx, store.storeId, next);
        await publishDraftPosts(tx, locked, personId);
        await this.record(tx, store, 'video.updated', {});
        const [video] = await this.toDraftVideos(
          tx,
          (await this.draftVideos(tx, store)).filter((one) =>
            next.some((post) => isDraftOf(one, post)),
          ),
        );
        if (video || next.length === 0) return video ?? null;
        // 下書きに残っていた投稿を、登録できた
        const ids = await this.registeredIds(tx, store.storeId, next[0]);
        const registered = await this.toVideos(tx, store.storeId, ids);
        const chosen = items[0]?.dishCategoryId ?? draft.categoryId;
        return registered.find((one) => one.dishCategoryId === chosen) ?? null;
      }
      const result = assertLinked(
        await linkByStore(
          tx,
          { storeId: store.storeId, personId },
          videoId,
          menuItemIds,
          true,
        ),
      );
      for (const itemId of result.unlinked)
        await dropDraftPost(tx, store.storeId, target.id, itemId);
      await recordLinks(this.audit, tx, store, videoId, result);
      const ids = await this.registeredIds(tx, store.storeId, target);
      return ids.includes(videoId)
        ? (await this.toVideos(tx, store.storeId, [videoId]))[0]
        : null;
    });
    this.dispatcher.kick();
    return video;
  }

  /** 店舗が追加した投稿を外す。お客様が使っている投稿は、お客様の投稿として残る */
  async remove(store: StoreContext, videoId: string): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { target, draft } = await this.lockVideo(tx, store, videoId);
      if (draft) await this.dropDraftVideo(tx, store, draft);
      else {
        const unlinked = await unlinkByStore(tx, store.storeId, videoId, {
          except: [],
        });
        for (const itemId of unlinked)
          await dropDraftPost(tx, store.storeId, target.id, itemId);
        await releaseAddedPosts(tx, store.storeId, videoId);
        await recordLinks(this.audit, tx, store, videoId, {
          linked: [],
          unlinked,
        });
      }
      await this.record(
        tx,
        store,
        'video.removed',
        { provider: target.provider },
        draft ? undefined : videoId,
      );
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
        AND media.added_by_store_id IS NULL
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

  /**
   * 店舗が料理を付けた、お客様の投稿。投稿者が料理を選択した投稿は含めない。
   * 料理の種類を変えると、関連付けの行だけが残り、料理には表示しない（menu-media.service.ts）。この場合も含めない
   */
  private async linkedGuestPostIds(storeId: string): Promise<string[]> {
    const rows = await this.transaction.db.$queryRaw<{ id: string }[]>`
      SELECT media.id FROM dish_media media
      WHERE media.added_by_store_id IS NULL AND ${POSTED_BY_SOMEONE}
        AND (media.id, media.dish_id) IN (
          SELECT link.dish_media_id, item.dish_id FROM restaurant_menu_items item
          JOIN restaurant_menu_item_media link ON link.menu_item_id = item.id AND link.kind = 'store_post'
          WHERE item.owner_store_id = ${storeId}::uuid AND item.deleted_at IS NULL)
      ORDER BY media.created_at DESC, media.id`;
    return rows.map((row) => row.id);
  }

  async posts(
    ids: readonly string[],
    tx: Tx = this.transaction.db,
  ): Promise<Map<string, GuestPost>> {
    const rows = await tx.dish_media.findMany({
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
      dishCategoryId: row.dishes.category_id,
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

  /** 鍵を取り、対象の投稿を読む。登録済みの投稿と、下書きの投稿のどちらかである */
  private async lockVideo(
    tx: Tx,
    store: StoreContext,
    videoId: string,
  ): Promise<{
    locked: LockedStore;
    target: { provider: string; id: string };
    draft: DraftVideo | null;
  }> {
    const addedPost = {
      id: videoId,
      added_by_store_id: store.storeId,
      deleted_at: null,
    };
    const known = await tx.dish_media.findFirst({
      where: addedPost,
      select: {
        dish_media_external_embeddings: {
          select: { provider: true, external_content_id: true },
        },
      },
    });
    const embed = known?.dish_media_external_embeddings;
    const { locked } = await lockPostsOf(
      tx,
      store,
      embed ? [embed.external_content_id] : [],
    );
    if (embed) {
      // 鍵を待つ間に、解約・運営者の交代・停止で外れた場合がある
      if ((await tx.dish_media.count({ where: addedPost })) === 0)
        throw notFound('NOT_FOUND');
      const target = {
        provider: embed.provider,
        id: embed.external_content_id,
      };
      return { locked, target, draft: null };
    }
    const draft = (await this.draftVideos(tx, store)).find(
      (one) => one.id === videoId,
    );
    if (!draft) throw notFound('NOT_FOUND');
    return { locked, target: draft.drafts[0].post, draft };
  }

  /** この店舗が追加し、登録済みの投稿の ID（投稿 1 件 × 料理の種類ごとに 1 行） */
  private async registeredIds(
    tx: Tx,
    storeId: string,
    { provider, id }: { provider: string; id: string },
  ): Promise<string[]> {
    const rows = await tx.dish_media.findMany({
      where: {
        added_by_store_id: storeId,
        deleted_at: null,
        dish_media_external_embeddings: {
          is: { provider, external_content_id: id },
        },
      },
      select: { id: true },
    });
    return rows.map((row) => row.id);
  }

  /** この投稿を、店舗が追加しているか（下書きを含む） */
  private async hasPost(
    tx: Tx,
    storeId: string,
    { response }: ReadPost,
  ): Promise<boolean> {
    const { provider, externalContentId: id } = response.source;
    if (!provider || !id) return false;
    const drafts = await readDraftPosts(tx, storeId);
    if (drafts.some((post) => post.provider === provider && post.id === id))
      return true;
    return (await this.registeredIds(tx, storeId, { provider, id })).length > 0;
  }

  /** 店舗の下書きの投稿。登録済みの投稿と同じ単位（投稿 × 料理の種類）にまとめる */
  private async draftVideos(
    tx: Tx,
    store: StoreContext,
  ): Promise<DraftVideo[]> {
    const posts = await readDraftPosts(tx, store.storeId);
    if (posts.length === 0) return [];
    const videos = new Map<string, DraftVideo>();
    for (const draft of await resolveDrafts(tx, store.restaurantId, posts)) {
      const { post, categoryId, problem } = draft;
      const reason = problem ?? 'pending';
      const id = draftId([post.provider, post.id, categoryId ?? reason]);
      const video = videos.get(id) ?? { id, drafts: [], categoryId, reason };
      video.drafts.push(draft);
      videos.set(id, video);
    }
    return [...videos.values()].reverse();
  }

  private async toDraftVideos(
    tx: Tx,
    drafts: readonly DraftVideo[],
  ): Promise<StoreVideo[]> {
    if (drafts.length === 0) return [];
    const categories = await tx.dish_categories.findMany({
      where: { id: { in: drafts.flatMap((one) => one.categoryId ?? []) } },
      select: { id: true, labels: true, label_en: true },
    });
    const nameOf = new Map(
      categories.map((category) => [category.id, categoryName(category)]),
    );
    return drafts.map(({ id, drafts: rows, categoryId, reason }) => ({
      id,
      provider: rows[0].post.provider as StoreVideo['provider'],
      url: rows[0].post.url,
      thumbnailUrl: null,
      dishName: categoryId ? (nameOf.get(categoryId) ?? null) : null,
      dishCategoryId: categoryId,
      playback: 'unknown',
      menuItemIds: rows.flatMap((row) => row.itemId ?? []),
      draftReason: reason,
      isGuestPost: false,
    }));
  }

  /** 下書きの投稿に、選択し直した料理を付ける。料理の種類は、登録済みの投稿と同じく 1 つにそろえる */
  private async redraft(
    tx: Tx,
    { drafts, categoryId }: DraftVideo,
    items: readonly Item[],
  ): Promise<{ provider: string; id: string; url: string; item: string }[]> {
    await this.categoryFor(tx, items, categoryId);
    if (categoryId) assertSameCategory(items, categoryId);
    const { provider, id, url } = drafts[0].post;
    return items.map((item) => ({ provider, id, url, item: item.id }));
  }

  /** 認証済みの店舗が投稿を外したときと同じく、料理との関連付けも消す */
  private async dropDraftVideo(
    tx: Tx,
    store: StoreContext,
    { drafts }: DraftVideo,
  ): Promise<void> {
    for (const { post } of drafts)
      if ('item' in post)
        await dropDraftPost(tx, store.storeId, post.id, post.item);
      else
        await dropDrafts(
          tx,
          store.storeId,
          (one) =>
            'category' in one &&
            one.provider === post.provider &&
            one.id === post.id &&
            one.category === post.category,
        );
  }

  private async assertRoom(tx: Tx, store: StoreContext): Promise<void> {
    const count = await tx.dish_media.count({
      where: { added_by_store_id: store.storeId, deleted_at: null },
    });
    const drafts = await this.draftVideos(tx, store);
    if (count + drafts.length > MAX_STORE_VIDEOS)
      throw unprocessable('TOO_MANY_ROWS', 'too many videos', {
        max: MAX_STORE_VIDEOS,
      });
  }

  /** 投稿を登録する料理の種類。選択した料理の種類を優先し、すべての料理で同じことを確かめる */
  private async categoryFor(
    tx: Tx,
    items: readonly Item[],
    chosen: string | null,
  ): Promise<string> {
    const categoryId =
      items.find((item) => item.dishCategoryId)?.dishCategoryId ?? chosen;
    if (!categoryId) throw unprocessable('DISH_CATEGORY_REQUIRED');
    assertSameCategory(items, categoryId);
    const known = await tx.dish_categories.count({ where: { id: categoryId } });
    if (known === 0) throw unprocessable('DISH_CATEGORY_REQUIRED');
    return categoryId;
  }

  private async findItems(
    tx: Tx,
    storeId: string,
    ids: readonly string[],
  ): Promise<Item[]> {
    if (ids.length === 0) return [];
    const rows = await tx.restaurant_menu_items.findMany({
      where: {
        id: { in: [...ids] },
        deleted_at: null,
        owner_store_id: storeId,
      },
      select: { id: true, dishes: { select: { category_id: true } } },
    });
    if (rows.length !== ids.length) throw notFound('NOT_FOUND');
    return rows.map((row) => ({
      id: row.id,
      dishCategoryId: row.dishes?.category_id ?? null,
    }));
  }

  private async menuItems(storeId: string): Promise<VideoMenuItem[]> {
    const rows = await this.transaction.db.restaurant_menu_items.findMany({
      where: { deleted_at: null, owner_store_id: storeId },
      orderBy: MENU_ORDER,
      select: {
        id: true,
        name: true,
        dishes: { select: { category_id: true } },
        section_id: true,
        restaurant_menu_sections: { select: { name: true } },
      },
    });
    return unsectionedFirst(rows).map((row) => ({
      id: row.id,
      name: row.name,
      sectionName: row.restaurant_menu_sections?.name ?? null,
      dishCategoryId: row.dishes?.category_id ?? null,
    }));
  }

  private async toVideos(
    tx: Tx,
    storeId: string,
    ids: readonly string[],
  ): Promise<StoreVideo[]> {
    const [posts, guestPosts, links] = await Promise.all([
      this.posts(ids, tx),
      tx.dish_media.findMany({
        where: { id: { in: [...ids] }, added_by_store_id: null },
        select: { id: true, dish_id: true },
      }),
      tx.restaurant_menu_item_media.findMany({
        where: itemLinksOf(storeId, ids),
        orderBy: [{ created_at: 'asc' }, { menu_item_id: 'asc' }],
        select: {
          menu_item_id: true,
          dish_media_id: true,
          restaurant_menu_items: { select: { dish_id: true } },
        },
      }),
    ]);
    return ids.flatMap((id) => {
      const post = posts.get(id);
      if (!post) return [];
      const { addedMs: _addedMs, ...shared } = post;
      const guestPost = guestPosts.find((row) => row.id === id);
      return {
        ...shared,
        menuItemIds: links
          .filter(
            (link) =>
              link.dish_media_id === id &&
              (!guestPost ||
                link.restaurant_menu_items.dish_id === guestPost.dish_id),
          )
          .map((link) => link.menu_item_id),
        draftReason: null,
        isGuestPost: guestPost !== undefined,
      };
    });
  }

  private record = (
    tx: Tx,
    store: StoreContext,
    action: string,
    detail: { provider?: string; isDraft?: boolean },
    targetId?: string,
  ) =>
    this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'video',
      targetId,
      detail,
    });
}

/** 店舗の鍵と、この処理で扱う投稿の鍵（下書きの投稿を含む）を取る */
async function lockPostsOf(
  tx: Tx,
  store: StoreContext,
  ids: readonly string[],
): Promise<{ locked: LockedStore; restaurantId: string }> {
  const locked = await lockActiveStore(tx, store.storeId);
  const { restaurantId } = locked;
  if (!restaurantId) throw conflict('STORE_NOT_LINKED');
  await lockRelatedPosts(tx, restaurantId, { draftsOf: store.storeId, ids });
  return { locked, restaurantId };
}

/** 下書きの投稿は行が無いため、投稿と料理の種類から、いつも同じ ID を作る */
function draftId(key: readonly string[]): string {
  const hex = createHash('sha256').update(JSON.stringify(key)).digest('hex');
  return [8, 4, 4, 4, 12]
    .reduce<{ at: number; parts: string[] }>(
      ({ at, parts }, length) => ({
        at: at + length,
        parts: [...parts, hex.slice(at, at + length)],
      }),
      { at: 0, parts: [] },
    )
    .parts.join('-');
}

const isDraftOf = (
  { drafts }: DraftVideo,
  { provider, id }: { provider: string; id: string },
): boolean => drafts[0].post.provider === provider && drafts[0].post.id === id;

function assertSameCategory(items: readonly Item[], categoryId: string): void {
  const mismatched = items.filter((item) => item.dishCategoryId !== categoryId);
  if (mismatched.length > 0)
    throw categoryMismatch(mismatched.map((item) => item.id));
}

/** 投稿と、この店舗の料理の関連付け */
const itemLinksOf = (
  storeId: string,
  dishMediaIds: readonly string[],
): Prisma.restaurant_menu_item_mediaWhereInput => ({
  dish_media_id: { in: [...dishMediaIds] },
  kind: { in: ['store_post', 'author_post'] },
  restaurant_menu_items: { is: { deleted_at: null, owner_store_id: storeId } },
});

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
