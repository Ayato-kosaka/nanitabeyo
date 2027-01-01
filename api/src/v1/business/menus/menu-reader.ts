import { Injectable } from '@nestjs/common';
import type { DeletedItem, DishCategoryChoice } from '@shared/contracts/menus';
import { taxRateAt, type TaxCategory } from '@shared/domain/billing';
import {
  type AllergenStatus,
  groupItems,
  type MenuItem,
  type MenuLabel,
  type MenuOption,
  type MenuSection,
  type ServingSlot,
  stockOf,
  type TaxToday,
  type Translations,
} from '@shared/domain/menu';
import { toServiceTime } from '@shared/domain/serviceDate';
import type { Prisma } from '../../../../../shared/prisma/client';
import { BusinessTransaction } from '../../../core/business';
import { MenuMediaService, STORE_MEDIA } from './menu-media.service';

const ITEM = {
  restaurant_menu_item_options: {
    orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
    select: {
      kind: true,
      name: true,
      price_delta_amount: true,
      serving_slot: true,
    },
  },
  dishes: {
    select: {
      dish_categories: { select: { id: true, labels: true, label_en: true } },
    },
  },
  restaurant_menu_item_media: STORE_MEDIA,
} satisfies Prisma.restaurant_menu_itemsInclude;
type ItemRow = Prisma.restaurant_menu_itemsGetPayload<{ include: typeof ITEM }>;

/** 見出しの順 → 見出しの中の順。結果は unsectionedFirst に渡して、画面と同じ順にする */
export const MENU_ORDER = [
  { restaurant_menu_sections: { sort_order: 'asc' } },
  { section_id: 'asc' },
  { sort_order: 'asc' },
  { id: 'asc' },
] satisfies Prisma.restaurant_menu_itemsOrderByWithRelationInput[];
/** 見出しの無い料理を先頭にする。SQL の並べ替えでは末尾になる */
export const unsectionedFirst = <T extends { section_id: string | null }>(
  rows: readonly T[],
): T[] => [
  ...rows.filter((row) => row.section_id === null),
  ...rows.filter((row) => row.section_id !== null),
];

const IN_ORDER = [
  { sort_order: 'asc' as const },
  { created_at: 'asc' as const },
  { id: 'asc' as const },
];

export type StoreClock = { storeId: string; timezone: string };
export const DELETED_ITEM_DAYS = 30;

/** #2197 / #2246 料理の読み取り。店舗向けの画面と一般向けの API が、同じ行を同じ形で受け取る */
@Injectable()
export class MenuReader {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly media: MenuMediaService,
  ) {}

  /** 店舗のいまの営業日。«本日売り切れ» と掲載期間は、暦日ではなくこれで判定する */
  async serviceDate(store: StoreClock): Promise<string> {
    const settings = await this.transaction.db.store_settings.findUnique({
      where: { store_id: store.storeId },
      select: { day_end_hour: true },
    });
    return toServiceTime(
      new Date(),
      store.timezone,
      settings?.day_end_hour ?? 29,
    ).serviceDate;
  }

  /** メニュー全体の提供を停止している時間帯。店舗ページを登録していない店舗には無い */
  async pausedSlots({
    storeId,
    restaurantId,
  }: {
    storeId: string;
    restaurantId: string | null;
  }): Promise<ServingSlot[]> {
    if (!restaurantId) return [];
    const page = await this.transaction.db.restaurant_profiles.findFirst({
      where: { restaurant_id: restaurantId, owner_store_id: storeId },
      select: { paused_slots: true },
    });
    return (page?.paused_slots ?? []) as ServingSlot[];
  }

  async tax(serviceDate: string): Promise<TaxToday> {
    const rows = await this.transaction.db.tax_rates.findMany({
      where: { country: 'JP' },
    });
    const rates = rows.map((row) => ({
      category: row.category as TaxCategory,
      validFrom: isoDate(row.valid_from),
      rateBp: row.rate_bp,
    }));
    return {
      standard: taxRateAt(rates, 'standard', serviceDate),
      food: taxRateAt(rates, 'food', serviceDate),
    };
  }

  /** 見出しと料理の全件。どちらも表示する順で、削除した料理は入らない */
  async contents(
    storeId: string,
    serviceDate: string,
  ): Promise<{ sections: MenuSection[]; items: MenuItem[] }> {
    const db = this.transaction.db;
    const [sections, items] = await Promise.all([
      db.restaurant_menu_sections.findMany({
        where: { owner_store_id: storeId },
        orderBy: IN_ORDER,
      }),
      db.restaurant_menu_items.findMany({
        where: { owner_store_id: storeId, deleted_at: null },
        orderBy: IN_ORDER,
        include: ITEM,
      }),
    ]);
    const inOrder = sections.map(toSection);
    return {
      sections: inOrder,
      // 料理の並び順は見出しの中で決まる。見出しの順にまとめて、画面に表示する順にそろえる
      items: groupItems(
        inOrder,
        items.map((row) => this.toItem(row, serviceDate)),
      ).flatMap((group) => group.items),
    };
  }

  /** 変更後の料理。削除した料理は入らない */
  async items(
    storeId: string,
    ids: readonly string[],
    serviceDate: string,
  ): Promise<MenuItem[]> {
    const rows = await this.transaction.db.restaurant_menu_items.findMany({
      where: {
        id: { in: [...ids] },
        owner_store_id: storeId,
        deleted_at: null,
      },
      orderBy: IN_ORDER,
      include: ITEM,
    });
    return rows.map((row) => this.toItem(row, serviceDate));
  }

  async deletedItems(storeId: string): Promise<DeletedItem[]> {
    const rows = await this.transaction.db.restaurant_menu_items.findMany({
      where: {
        owner_store_id: storeId,
        deleted_at: {
          gt: new Date(Date.now() - DELETED_ITEM_DAYS * 86_400_000),
        },
      },
      orderBy: { deleted_at: 'desc' },
      take: 200,
      select: { id: true, name: true, deleted_at: true },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      deletedMs: (row.deleted_at as Date).getTime(),
    }));
  }

  private toItem = (row: ItemRow, serviceDate: string): MenuItem => ({
    ...toItemFields(row, serviceDate),
    media: this.media.toMenuMedia(row.restaurant_menu_item_media),
  });
}

const isoDate = (date: Date): string => date.toISOString().slice(0, 10);
const toAmount = (value: bigint | null): number | null =>
  value === null ? null : Number(value);

export const toSection = (row: {
  id: string;
  name: string;
  translations: Prisma.JsonValue;
  sort_order: number;
}): MenuSection => ({
  id: row.id,
  name: row.name,
  translations: row.translations as Translations,
  sortOrder: row.sort_order,
});

type CategoryLabels = { labels: Prisma.JsonValue; label_en: string };
export const categoryName = (row: CategoryLabels): string =>
  (row.labels as Record<string, string> | null)?.ja || row.label_en;
export const toCategoryChoice = (
  row: CategoryLabels & { id: string },
): DishCategoryChoice => ({ id: row.id, name: categoryName(row) });

const toItemFields = (
  row: ItemRow,
  serviceDate: string,
): Omit<MenuItem, 'media'> => ({
  id: row.id,
  sectionId: row.section_id,
  name: row.name,
  description: row.description,
  priceAmount: toAmount(row.price_amount),
  lunchPriceAmount: toAmount(row.lunch_price_amount),
  takeoutPriceAmount: toAmount(row.takeout_price_amount),
  deliveryPriceAmount: toAmount(row.delivery_price_amount),
  priceCurrency: row.price_currency,
  priceIncludesTax: row.price_includes_tax,
  isAlcohol: row.is_alcohol,
  priceNote: row.price_note,
  allergenStatus: row.allergen_status as AllergenStatus,
  allergens: row.allergens,
  mayContain: row.may_contain,
  allergenCheckedMs: row.allergen_checked_at?.getTime() ?? null,
  labels: row.labels as MenuLabel[],
  isSignature: row.is_signature,
  ...stockOf(
    {
      isAvailable: row.is_available,
      lunchSoldOutOn: row.lunch_sold_out_on && isoDate(row.lunch_sold_out_on),
      dinnerSoldOutOn:
        row.dinner_sold_out_on && isoDate(row.dinner_sold_out_on),
      servingSlots: row.serving_slots as ServingSlot[],
    },
    serviceDate,
  ),
  isPublished: row.is_published,
  listedFrom: row.listed_from && isoDate(row.listed_from),
  listedUntil: row.listed_until && isoDate(row.listed_until),
  servingSlots: row.serving_slots as ServingSlot[],
  serveFromMinute: row.serve_from_minute,
  serveUntilMinute: row.serve_until_minute,
  translations: row.translations as Translations,
  dishCategory: row.dishes && toCategoryChoice(row.dishes.dish_categories),
  options: row.restaurant_menu_item_options.map(
    (option): MenuOption => ({
      kind: option.kind as MenuOption['kind'],
      name: option.name,
      priceDelta: Number(option.price_delta_amount),
      servingSlot: option.serving_slot as ServingSlot | null,
    }),
  ),
  sortOrder: row.sort_order,
  lockNo: row.lock_no,
});
