import { Injectable, NotFoundException } from '@nestjs/common';
import type {
  PublicMenus,
  PublicNews,
  PublicPhoto,
  PublicPhotos,
  PublicReply,
  PublicVideo,
} from '@shared/contracts/menus';
import type { NewsTranslations } from '@shared/contracts/storeNews';
import type { PhotoKind } from '@shared/contracts/storeMedia';
import {
  isInPeriod,
  type MenuLanguage,
  toPublicMenu,
} from '@shared/domain/menu';
import { BusinessTransaction } from '../../../core/business';
import { hasBusinessStores } from '../../restaurants/managed-store';
import { toStoreImage } from '../media/store-image-files';
import { MenuPublisher } from '../menus/menu-publisher';
import { MenuReader, type StoreClock } from '../menus/menu-reader';
import { VoicesService } from './voices.service';

const MAX_NEWS = 20;
const MAX_VIDEOS = 60;

/**
 * #2194 店が自分で出したもの（メニュー・写真・お知らせ・動画）を、店のページへ渡す。
 *
 * 【設計】
 * - 出すのは «店舗認証の済んだ、閉店していない店» が «公開した» 行だけ。同じ店を名乗る別の申請が
 *   下書きを持っていても、ここからは見えない。
 * - 店舗ページを非公開にしている間は、公開済みの行も含めて何も返さない（`restaurant_profiles.is_published`）。
 * - 店向けの表がまだ無い DB でも、店のページが開かなくなってはいけない。無ければ «まだ何も出していない» と返す。
 */
@Injectable()
export class StorePagesService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly reader: MenuReader,
    private readonly publisher: MenuPublisher,
    private readonly voices: VoicesService,
  ) {}

  async menus(restaurantId: string, language: string): Promise<PublicMenus> {
    const store = await this.findStore(restaurantId);
    if (!store) return { menus: [], updatedMs: null };
    await this.publisher.publishDue(store.storeId);
    const serviceDate = await this.reader.serviceDate(store);
    const summaries = await this.reader.summaries(
      this.transaction.db,
      store.storeId,
      serviceDate,
    );
    const shown = summaries.filter(
      (menu) => menu.status === 'published' && isInPeriod(menu, serviceDate),
    );
    if (shown.length === 0) return { menus: [], updatedMs: null };
    const [{ sections, items }, tax, videos] = await Promise.all([
      this.reader.contents(
        shown.map((menu) => menu.id),
        serviceDate,
      ),
      this.reader.tax(serviceDate),
      this.videos(restaurantId),
    ]);
    const videosOf = new Map<string, string[]>();
    for (const { dishMediaId, menuItemIds } of videos)
      for (const itemId of menuItemIds)
        videosOf.set(itemId, [...(videosOf.get(itemId) ?? []), dishMediaId]);
    return {
      menus: shown
        .map((menu) =>
          toPublicMenu(
            menu,
            sections.filter((section) => section.menuId === menu.id),
            items.filter((item) => item.menuId === menu.id),
            tax,
            language,
            videosOf,
          ),
        )
        .filter((menu) => menu.sections.length > 0),
      updatedMs: Math.max(...shown.map((menu) => menu.updatedMs)),
    };
  }

  async photos(restaurantId: string): Promise<PublicPhotos> {
    const store = await this.findStore(restaurantId);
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
    // 代表を選んでいない店は、先頭の写真で埋める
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
    const store = await this.findStore(restaurantId);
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
   * 店が並べた投稿。上に固定したもの → 新しく足したもの の順。中身は投稿の口（/v1/dish-media）が返す。
   * 削除されたものと、SNS の側で再生できないと分かったものは出さない。
   */
  async videos(restaurantId: string): Promise<PublicVideo[]> {
    const store = await this.findStore(restaurantId);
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
        dish_media: {
          select: {
            restaurant_menu_item_media: {
              where: {
                restaurant_menu_items: {
                  is: {
                    deleted_at: null,
                    is_hidden: false,
                    restaurant_menus: {
                      is: {
                        owner_store_id: store.storeId,
                        is_published: true,
                        deleted_at: null,
                      },
                    },
                  },
                },
              },
              select: { menu_item_id: true },
            },
          },
        },
      },
    });
    return rows.map((row) => ({
      dishMediaId: row.dish_media_id,
      isPinned: row.pinned_order !== null,
      isOfficial: row.social_account_id !== null,
      menuItemIds: row.dish_media.restaurant_menu_item_media.map(
        (link) => link.menu_item_id,
      ),
    }));
  }

  async replies(restaurantId: string): Promise<PublicReply[]> {
    const store = await this.findStore(restaurantId);
    return store ? this.voices.published(store.storeId) : [];
  }

  /** その店のページを公開している店。ページを非公開にしている間は null。店そのものが無ければ 404 */
  private async findStore(restaurantId: string): Promise<StoreClock | null> {
    const db = this.transaction.db;
    const restaurant = await db.restaurants.findUnique({
      where: { id: restaurantId },
      select: { id: true },
    });
    if (!restaurant) throw new NotFoundException('Restaurant not found');
    if (!(await hasBusinessStores(db))) return null;
    const store = await db.stores.findFirst({
      where: {
        restaurant_id: restaurantId,
        verification_status: 'verified',
        status: { not: 'closed' },
      },
      select: { id: true, timezone: true },
    });
    if (!store) return null;
    // 非公開にしても、メニューや写真の行の is_published は変わらない。ページの公開状態はここで確かめる
    const page = await db.restaurant_profiles.findFirst({
      where: {
        restaurant_id: restaurantId,
        owner_store_id: store.id,
        is_published: true,
      },
      select: { restaurant_id: true },
    });
    return page && { storeId: store.id, timezone: store.timezone };
  }
}
