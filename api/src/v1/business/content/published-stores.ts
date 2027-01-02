import { Injectable, NotFoundException } from '@nestjs/common';
import { BusinessTransaction } from '../../../core/business';
import { hasBusinessStores } from '../../restaurants/managed-store';
import type { ServingSlot } from '@shared/domain/menu';
import type { StoreClock } from '../menus/menu-reader';

/** pausedSlots: 店舗が、店舗ページと提案への表示を止めている時間帯 */
export type PublishedStore = StoreClock & {
  pausedSlots: readonly ServingSlot[];
};

/** #2194 一般向けに登録内容を表示してよい店舗 */
@Injectable()
export class PublishedStores {
  constructor(private readonly transaction: BusinessTransaction) {}

  /**
   * 店舗認証が完了し、閉店しておらず、店舗ページを公開している店舗。無ければ null。店舗マスターに無ければ 404。
   *
   * 【設計】店舗ページを非公開にしても、料理や写真の行の is_published は変わらない。ページの公開状態はここで確かめる。
   */
  async find(restaurantId: string): Promise<PublishedStore | null> {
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
    const page = await db.restaurant_profiles.findFirst({
      where: {
        restaurant_id: restaurantId,
        owner_store_id: store.id,
        is_published: true,
      },
      select: { paused_slots: true },
    });
    return (
      page && {
        storeId: store.id,
        timezone: store.timezone,
        pausedSlots: page.paused_slots as ServingSlot[],
      }
    );
  }
}
