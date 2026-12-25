import { Injectable } from '@nestjs/common';
import type {
  PublicNews,
  PublicPhoto,
  PublicPhotos,
  PublicReply,
  PublicVideo,
} from '@shared/contracts/menus';
import type { NewsTranslations } from '@shared/contracts/storeNews';
import type { PhotoKind } from '@shared/contracts/storeMedia';
import type { MenuLanguage } from '@shared/domain/menu';
import { BusinessTransaction } from '../../../core/business';
import { findLinkedItemIds } from '../../dish-media/menu-item-links';
import { toStoreImage } from '../media/store-image-files';
import { PublishedStores } from './published-stores';
import { VoicesService } from './voices.service';

const MAX_NEWS = 20;
const MAX_VIDEOS = 60;

/**
 * #2194 店舗が登録した写真・お知らせ・動画・返信を、一般向けの店舗詳細へ渡す。料理は store-dishes.service.ts。
 *
 * 【設計】
 * - 返すのは PublishedStores が認めた店舗の、公開した行だけ。同じ店舗を名乗る別の申請が下書きを持っていても、
 *   ここからは見えない。
 * - 店舗向けの表がまだ無い DB でも、店舗詳細を開けるようにする。無ければ空を返す。
 */
@Injectable()
export class StorePagesService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly stores: PublishedStores,
    private readonly voices: VoicesService,
  ) {}

  async photos(restaurantId: string): Promise<PublicPhotos> {
    const store = await this.stores.find(restaurantId);
    if (!store) return { cover: null, photos: [] };
    const rows = await this.transaction.db.restaurant_photos.findMany({
      where: { owner_store_id: store.storeId, is_published: true },
      orderBy: [{ sort_order: 'asc' }, { created_at: 'asc' }, { id: 'asc' }],
    });
    const photos = rows.flatMap((row): PublicPhoto[] => {
      const image = toStoreImage(row.image_path);
      if (!image) return [];
      return [
        {
          id: row.id,
          kind: row.kind as PhotoKind,
          image,
          width: row.width,
          height: row.height,
          caption: row.caption,
        },
      ];
    });
    // 代表を選択していない店舗は、先頭の写真を使う
    const cover =
      photos.find((photo) => photo.kind === 'cover') ?? photos[0] ?? null;
    return {
      cover,
      photos: photos.filter(
        (photo) => photo.image.fullUrl !== cover?.image.fullUrl,
      ),
    };
  }

  async news(restaurantId: string, language: string): Promise<PublicNews[]> {
    const store = await this.stores.find(restaurantId);
    if (!store) return [];
    const now = new Date();
    const rows = await this.transaction.db.restaurant_news.findMany({
      where: {
        owner_store_id: store.storeId,
        is_published: true,
        starts_at: { lte: now },
        ends_at: { gt: now },
      },
      orderBy: [{ starts_at: 'desc' }, { id: 'asc' }],
      take: MAX_NEWS,
    });
    return rows.map((row) => {
      const translated = (row.translations as NewsTranslations)[
        language as MenuLanguage
      ];
      return {
        id: row.id,
        title: translated?.title || row.title,
        body: translated?.body || row.body,
        image: toStoreImage(row.image_path),
        startsMs: row.starts_at.getTime(),
        endsMs: row.ends_at.getTime(),
        showsOnBooking: row.shows_on_booking,
      };
    });
  }

  /**
   * 店舗が並べた投稿。固定したもの → 新しく追加したもの の順。投稿の内容は /v1/dish-media が返す。
   * 削除されたものと、SNS で再生できないと判定したものは含めない。
   */
  async videos(restaurantId: string): Promise<PublicVideo[]> {
    const store = await this.stores.find(restaurantId);
    if (!store) return [];
    const rows = await this.transaction.db.restaurant_featured_media.findMany({
      where: {
        owner_store_id: store.storeId,
        is_published: true,
        dish_media: {
          is: {
            deleted_at: null,
            OR: [
              { dish_media_external_embeddings: { is: null } },
              {
                dish_media_external_embeddings: {
                  is: { playback_status: { not: 'not_playable' } },
                },
              },
            ],
          },
        },
      },
      orderBy: [
        { pinned_order: { sort: 'asc', nulls: 'last' } },
        { created_at: 'desc' },
      ],
      take: MAX_VIDEOS,
      select: {
        dish_media_id: true,
        pinned_order: true,
        social_account_id: true,
      },
    });
    const itemsOf = await findLinkedItemIds(
      this.transaction.db,
      rows.map((row) => row.dish_media_id),
    );
    return rows.map((row) => ({
      dishMediaId: row.dish_media_id,
      isPinned: row.pinned_order !== null,
      isOfficial: row.social_account_id !== null,
      menuItemIds: itemsOf.get(row.dish_media_id) ?? [],
    }));
  }

  async replies(restaurantId: string): Promise<PublicReply[]> {
    const store = await this.stores.find(restaurantId);
    return store ? this.voices.published(store.storeId) : [];
  }
}
