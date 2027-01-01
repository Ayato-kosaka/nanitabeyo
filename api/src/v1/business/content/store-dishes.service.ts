import { Injectable, NotFoundException } from '@nestjs/common';
import type {
  DishCardMedia,
  dishCardMediaInput,
  DishCardSummary,
  RestaurantDishes,
} from '@shared/contracts/dishes';
import {
  buildDishCards,
  buildPriceList,
  captionOf,
  type CardMedia,
  type DishCard,
  type DishCategory,
  dishFiltersOf,
  type GuestDish,
  isDrinkCategory,
  type MediaOrigin,
  toGuestDish,
} from '@shared/domain/dishCards';
import {
  listingOf,
  type MenuItem,
  type MenuSection,
  servedSlots,
} from '@shared/domain/menu';
import type { z } from 'zod';
import { BusinessTransaction } from '../../../core/business';
import { StorageService } from '../../../core/storage/storage.service';
import { roundToOneDecimal } from '../../../core/utils/backend-utils';
import { NOT_AUTHORED_BY_DELETED_USER } from '../../dish-media/deleted-user-filter';
import { buildDishMediaThumbnailUrl } from '../../dish-media/dish-media-thumbnail';
import { DishMediaService } from '../../dish-media/dish-media.service';
import { IS_ITEM_OF_DM, ORIGIN_RANK_OF_DM } from '../../dish-media/store-media';
import { VISIBLE_DISH_MEDIA_CONDITIONS } from '../../dish-media/usable-dish-media-filter';
import { PostDisclosures } from '../ads/post-disclosures';
import { exceptPostsBy } from '../../user-blocks/user-blocks';
import { UserBlocks } from '../../user-blocks/user-blocks.service';
import { MenuReader } from '../menus/menu-reader';
import { type PublishedStore, PublishedStores } from './published-stores';

/** 1 店舗で集計する素材の上限。店舗の素材を先に、投稿はいいねの多い順に読む */
const MAX_MEDIA = 2_000;

type Query = {
  language: string;
  selectedCategoryId: string | null;
  /** #2402 見る人。ブロックの関係にある人の投稿を、表紙・枚数・素材から除く */
  viewerId: string;
};
type Built = {
  sections: MenuSection[];
  items: MenuItem[];
  dishes: GuestDish[];
  categories: Map<string, DishCategory>;
  cards: DishCard[];
};

/**
 * #2246 一般向けの «この店の料理»。店舗が登録した料理と、お客様の投稿を 1 つの一覧にする。
 *
 * 【設計】1 枚の単位・並び順・表示名・出所・表紙の規則は shared/domain/dishCards.ts に置き、ここは DB の読み取りだけを行う。
 * 店舗向けの登録が無い店舗でも、投稿だけの一覧を返す。
 */
@Injectable()
export class StoreDishesService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly stores: PublishedStores,
    private readonly reader: MenuReader,
    private readonly posts: DishMediaService,
    private readonly disclosures: PostDisclosures,
    private readonly storage: StorageService,
    private readonly blocks: UserBlocks,
  ) {}

  async list(restaurantId: string, query: Query): Promise<RestaurantDishes> {
    const { sections, items, dishes, cards } = await this.build(
      restaurantId,
      query,
    );
    return {
      cards: await this.toSummaries(cards),
      priceList: buildPriceList(sections, items, dishes, cards, query.language),
      filters: dishFiltersOf(dishes, cards),
    };
  }

  /** 1 枚の素材。再生する順に、投稿の内容と一緒に返す */
  async media(
    restaurantId: string,
    cardId: string,
    query: Query &
      Pick<z.output<typeof dishCardMediaInput>, 'cursor' | 'limit'>,
  ): Promise<DishCardMedia> {
    const { cards, categories } = await this.build(restaurantId, query);
    const card = cards.find((one) => one.id === cardId);
    if (!card) throw new NotFoundException('Dish card not found');
    // 前のページの最後の素材が削除された場合は、続きを返さない（先頭から重複して返さないため）
    const start = query.cursor
      ? card.media.findIndex((one) => one.id === query.cursor) + 1 ||
        card.media.length
      : 0;
    const page = card.media.slice(start, start + query.limit);
    const [{ items }, [summary]] = await Promise.all([
      this.posts.fetchDishMediaEntryItems(
        page.map((one) => one.id),
        { userId: query.viewerId },
      ),
      this.toSummaries([card]),
    ]);
    const entryOf = new Map(items.map((entry) => [entry.dish_media.id, entry]));
    const category = categories.get(card.dishCategoryId)?.name ?? '';
    return {
      items: page.flatMap((one) => {
        const entry = entryOf.get(one.id);
        return entry
          ? {
              origin: one.origin,
              ...captionOf(one, card.dish, category),
              entry,
            }
          : [];
      }),
      nextCursor:
        start + page.length < card.media.length
          ? (page.at(-1)?.id ?? null)
          : null,
      card: summary,
      dish: card.dish,
    };
  }

  private async build(
    restaurantId: string,
    { language, selectedCategoryId, viewerId }: Query,
  ): Promise<Built> {
    const store = await this.stores.find(restaurantId);
    const [{ sections, items, tax }, media] = await Promise.all([
      this.listed(store),
      this.findMedia(restaurantId, store?.storeId ?? null, viewerId),
    ]);
    const categories = await this.findCategories(
      [
        ...items.map((item) => item.dishCategory.id),
        ...media.map((one) => one.dishCategoryId),
      ],
      language,
    );
    const dishes = items.map((item) =>
      toGuestDish(item, {
        tax,
        language,
        isDrink: categories.get(item.dishCategory.id)?.isDrink,
        pausedSlots: store?.pausedSlots,
      }),
    );
    return {
      sections,
      items,
      dishes,
      categories,
      cards: buildDishCards({ dishes, media, categories, selectedCategoryId }),
    };
  }

  /** 掲載中の料理。店舗の表示順 */
  private async listed(store: PublishedStore | null) {
    const serviceDate = store ? await this.reader.serviceDate(store) : null;
    if (!store || !serviceDate)
      return { sections: [], items: [], tax: { standard: 0, food: 0 } };
    const [{ sections, items }, tax] = await Promise.all([
      this.reader.contents(store.storeId, serviceDate),
      this.reader.tax(serviceDate),
    ]);
    return {
      sections,
      tax,
      items: items.flatMap((item) =>
        item.dishCategory &&
        listingOf(item, serviceDate) === 'listed' &&
        servedSlots(item.servingSlots, store.pausedSlots).length > 0
          ? { ...item, dishCategory: item.dishCategory }
          : [],
      ),
    };
  }

  private async findMedia(
    restaurantId: string,
    storeId: string | null,
    viewerId: string,
  ): Promise<CardMedia[]> {
    const blockedIds = await this.blocks.of(viewerId);
    const rows = await this.transaction.db.$queryRaw<
      {
        id: string;
        dish_id: string;
        category_id: string;
        origin: MediaOrigin;
        is_video: boolean;
        like_count: number;
        links: { menuItemId: string; sortOrder: number }[];
      }[]
    >`
      SELECT dm.id, dm.dish_id, d.category_id,
        CASE
          WHEN dm.owner_store_id IS NOT NULL THEN 'store'
          WHEN dm.added_by_store_id IS NOT NULL THEN 'added'
          ELSE 'guest'
        END AS origin,
        dm.media_type = 'video' OR EXISTS (
          SELECT 1 FROM dish_media_external_embeddings embed
          WHERE embed.dish_media_id = dm.id
            AND (embed.provider IN ('youtube', 'tiktok') OR embed.canonical_url LIKE '%/reel/%')
        ) AS is_video,
        COALESCE(dmar.like_total, 0)::int AS like_count,
        COALESCE((
          SELECT jsonb_agg(jsonb_build_object('menuItemId', rmi.id, 'sortOrder', rmim.sort_order))
          FROM restaurant_menu_item_media rmim
          JOIN restaurant_menu_items rmi ON rmi.id = rmim.menu_item_id
            AND rmi.owner_store_id = ${storeId}::uuid
            AND ${IS_ITEM_OF_DM}
          WHERE rmim.dish_media_id = dm.id
        ), '[]'::jsonb) AS links
      FROM dish_media dm
      JOIN dishes d ON d.id = dm.dish_id
      LEFT JOIN dish_media_analysis_results dmar ON dmar.dish_media_id = dm.id
      WHERE d.restaurant_id = ${restaurantId}::uuid
        ${VISIBLE_DISH_MEDIA_CONDITIONS}${exceptPostsBy(blockedIds)}
      ORDER BY dm.owner_store_id IS NULL, like_count DESC, ${ORIGIN_RANK_OF_DM}, dm.created_at DESC, dm.id
      LIMIT ${MAX_MEDIA}`;
    return rows.map((row) => ({
      id: row.id,
      dishId: row.dish_id,
      dishCategoryId: row.category_id,
      origin: row.origin,
      isVideo: row.is_video,
      likeCount: row.like_count,
      links: row.links,
    }));
  }

  private async findCategories(
    ids: readonly string[],
    language: string,
  ): Promise<Map<string, DishCategory>> {
    const rows = await this.transaction.db.dish_categories.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, labels: true, label_en: true, tags: true },
    });
    return new Map(
      rows.map((row) => [
        row.id,
        {
          id: row.id,
          name:
            (row.labels as Record<string, string> | null)?.[language] ||
            row.label_en,
          isDrink: isDrinkCategory(row),
        },
      ]),
    );
  }

  private async toSummaries(
    cards: readonly DishCard[],
  ): Promise<DishCardSummary[]> {
    const covers = cards.map((card) => card.media[0]);
    const [thumbnails, sponsored, ratings] = await Promise.all([
      this.findThumbnails(covers.map((cover) => cover.id)),
      this.disclosures.of(covers.map((cover) => cover.id)),
      this.findRatings(
        cards.flatMap((card) => (card.dish ? [] : card.media[0].dishId)),
      ),
    ]);
    return cards.map((card, index): DishCardSummary => {
      const cover = covers[index];
      return {
        id: card.id,
        type: card.dish ? 'registered' : 'posts',
        menuItemId: card.dish?.id ?? null,
        dishId: cover.dishId,
        dishCategoryId: card.dishCategoryId,
        name: card.name,
        price: card.dish?.price ?? null,
        rating: card.dish ? null : (ratings.get(cover.dishId) ?? null),
        cover: {
          dishMediaId: cover.id,
          thumbnailUrl: thumbnails.get(cover.id) ?? null,
          isVideo: cover.isVideo,
          origin: cover.origin,
          isSponsored: sponsored.has(cover.id),
        },
        mediaCount: card.media.length,
        servingSlots: card.servingSlots,
        isDrink: card.isDrink,
        isSoldOut: card.isSoldOut,
        soldOutSlots: card.soldOutSlots,
      };
    });
  }

  private async findThumbnails(
    ids: readonly string[],
  ): Promise<Map<string, string | null>> {
    const rows = await this.transaction.db.dish_media.findMany({
      where: { id: { in: [...ids] }, deleted_at: null },
      select: {
        id: true,
        thumbnail_path: true,
        thumbnail_processing_status: true,
        dish_media_external_embeddings: { select: { thumbnail_url: true } },
      },
    });
    return new Map(
      rows.map((row) => [
        row.id,
        buildDishMediaThumbnailUrl(this.storage, row) ??
          row.dish_media_external_embeddings?.thumbnail_url ??
          null,
      ]),
    );
  }

  /** 評価の平均と件数。投稿の一覧（dish-media.repository.ts）と同じ条件・同じ桁で数える */
  private async findRatings(
    dishIds: readonly string[],
  ): Promise<Map<string, { average: number; count: number }>> {
    const rows = await this.transaction.db.dish_reviews.groupBy({
      by: ['dish_id'],
      where: {
        dish_id: { in: [...dishIds] },
        deleted_at: null,
        ...NOT_AUTHORED_BY_DELETED_USER,
      },
      _avg: { rating: true },
      _count: { dish_id: true },
    });
    return new Map(
      rows.flatMap((row) =>
        row.dish_id
          ? [
              [
                row.dish_id,
                {
                  average: roundToOneDecimal(row._avg.rating ?? 0),
                  count: row._count.dish_id,
                },
              ] as const,
            ]
          : [],
      ),
    );
  }
}
