import { Injectable } from '@nestjs/common';
import type {
  DeletedItem,
  DishCategoryChoice,
  MenuSummary,
} from '@shared/contracts/menus';
import { taxRateAt, type TaxCategory } from '@shared/domain/billing';
import {
  type AllergenStatus,
  type MenuItem,
  type MenuKind,
  type MenuLabel,
  type MenuOption,
  type MenuSection,
  menuStatusOf,
  stockOf,
  type TaxToday,
  type Translations,
} from '@shared/domain/menu';
import { toServiceTime } from '@shared/domain/serviceDate';
import { Prisma } from '../../../../../shared/prisma/client';
import { BusinessTransaction, notFound, type Tx } from '../../../core/business';
import { MenuPhotosService, STORE_PHOTOS } from './menu-photos.service';

const ITEM = {
  restaurant_menu_item_options: {
    orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
    select: { kind: true, name: true, price_delta_amount: true },
  },
  dish_categories: { select: { id: true, labels: true, label_en: true } },
  restaurant_menu_item_media: STORE_PHOTOS,
} satisfies Prisma.restaurant_menu_itemsInclude;
type ItemRow = Prisma.restaurant_menu_itemsGetPayload<{ include: typeof ITEM }>;

type SummaryRow = {
  id: string;
  kind: string;
  name: string;
  description: string | null;
  translations: Translations;
  is_published: boolean;
  publish_at: Date | null;
  last_published_at: Date | null;
  valid_from: string | null;
  valid_until: string | null;
  item_count: number;
  sold_out_count: number;
  unpriced_count: number;
  unchecked_count: number;
  uncategorized_count: number;
  updated_at: Date;
  lock_no: number;
};

export type StoreClock = { storeId: string; timezone: string };
export const DELETED_ITEM_DAYS = 30;

/** #2197 メニューの読み取り。店の画面と一般向けの口が、同じ行を同じ形で受け取る */
@Injectable()
export class MenuReader {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly photos: MenuPhotosService,
  ) {}

  /** 店のいまの営業日。«今日だけ売り切れ» と期間は、暦の日ではなくこれで数える */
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

  /** 消したものは入らない。menuIds を省くと店の全部 */
  async summaries(
    db: Tx,
    storeId: string,
    serviceDate: string,
    menuId?: string,
  ): Promise<MenuSummary[]> {
    const rows = await db.$queryRaw<SummaryRow[]>`
      WITH published AS (
        SELECT target_id, max(created_at) AS at FROM business.audit_logs
        WHERE store_id = ${storeId}::uuid AND action = 'menu.published' AND result = 'ok'
        GROUP BY target_id
      )
      SELECT menu.id, menu.kind, menu.name, menu.description, menu.translations, menu.is_published,
        menu.publish_at, published.at AS last_published_at, menu.valid_from::text, menu.valid_until::text,
        menu.updated_at, menu.lock_no, counts.*
      FROM restaurant_menus menu
      LEFT JOIN published ON published.target_id = menu.id::text
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS item_count,
          (count(*) FILTER (WHERE NOT is_available OR sold_out_on >= ${serviceDate}::date))::int AS sold_out_count,
          (count(*) FILTER (WHERE price_amount IS NULL AND takeout_price_amount IS NULL
            AND delivery_price_amount IS NULL AND price_note IS NULL))::int AS unpriced_count,
          (count(*) FILTER (WHERE allergen_status = 'unchecked'))::int AS unchecked_count,
          (count(*) FILTER (WHERE dish_category_id IS NULL AND NOT is_hidden))::int AS uncategorized_count
        FROM restaurant_menu_items item WHERE item.menu_id = menu.id AND item.deleted_at IS NULL
      ) counts
      WHERE menu.owner_store_id = ${storeId}::uuid AND menu.deleted_at IS NULL
        ${menuId ? Prisma.sql`AND menu.id = ${menuId}::uuid` : Prisma.empty}
      ORDER BY menu.sort_order, menu.created_at, menu.id`;
    return rows.map(toSummary);
  }

  async summary(
    db: Tx,
    storeId: string,
    serviceDate: string,
    menuId: string,
  ): Promise<MenuSummary> {
    const [found] = await this.summaries(db, storeId, serviceDate, menuId);
    if (!found) throw notFound('NOT_FOUND');
    return found;
  }

  async contents(
    menuIds: readonly string[],
    serviceDate: string,
  ): Promise<{
    sections: (MenuSection & { menuId: string })[];
    items: MenuItem[];
  }> {
    const db = this.transaction.db;
    const [sections, items] = await Promise.all([
      db.restaurant_menu_sections.findMany({
        where: { menu_id: { in: [...menuIds] } },
        orderBy: [{ sort_order: 'asc' }, { created_at: 'asc' }, { id: 'asc' }],
      }),
      db.restaurant_menu_items.findMany({
        where: { menu_id: { in: [...menuIds] }, deleted_at: null },
        orderBy: [{ sort_order: 'asc' }, { created_at: 'asc' }, { id: 'asc' }],
        include: ITEM,
      }),
    ]);
    return {
      sections: sections.map((row) => ({
        menuId: row.menu_id,
        ...toSection(row),
      })),
      items: items.map((row) => this.toItem(row, serviceDate)),
    };
  }

  /** 直した後の品。消したものは入らない */
  async items(
    ids: readonly string[],
    serviceDate: string,
  ): Promise<MenuItem[]> {
    const rows = await this.transaction.db.restaurant_menu_items.findMany({
      where: { id: { in: [...ids] }, deleted_at: null },
      include: ITEM,
    });
    return rows.map((row) => this.toItem(row, serviceDate));
  }

  async deletedItems(menuId: string): Promise<DeletedItem[]> {
    const rows = await this.transaction.db.restaurant_menu_items.findMany({
      where: {
        menu_id: menuId,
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
    photos: this.photos.toMenuPhotos(row.restaurant_menu_item_media),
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

const toSummary = (row: SummaryRow): MenuSummary => {
  const publishAtMs = row.publish_at?.getTime() ?? null;
  const lastPublishedMs = row.last_published_at?.getTime() ?? null;
  return {
    id: row.id,
    kind: row.kind as MenuKind,
    name: row.name,
    description: row.description,
    translations: row.translations,
    status: menuStatusOf({
      isPublished: row.is_published,
      publishAtMs,
      lastPublishedMs,
    }),
    publishAtMs,
    lastPublishedMs,
    validFrom: row.valid_from,
    validUntil: row.valid_until,
    itemCount: row.item_count,
    soldOutCount: row.sold_out_count,
    unpricedCount: row.unpriced_count,
    allergenUncheckedCount: row.unchecked_count,
    uncategorizedCount: row.uncategorized_count,
    updatedMs: row.updated_at.getTime(),
    lockNo: row.lock_no,
  };
};

type CategoryLabels = { labels: Prisma.JsonValue; label_en: string };
export const categoryName = (row: CategoryLabels): string =>
  (row.labels as Record<string, string> | null)?.ja || row.label_en;
export const toCategoryChoice = (
  row: CategoryLabels & { id: string },
): DishCategoryChoice => ({ id: row.id, name: categoryName(row) });

const toItemFields = (
  row: ItemRow,
  serviceDate: string,
): Omit<MenuItem, 'photos'> => ({
  id: row.id,
  menuId: row.menu_id,
  sectionId: row.section_id,
  name: row.name,
  description: row.description,
  priceAmount: toAmount(row.price_amount),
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
  stock: stockOf(
    {
      isAvailable: row.is_available,
      soldOutOn: row.sold_out_on ? isoDate(row.sold_out_on) : null,
    },
    serviceDate,
  ),
  isHidden: row.is_hidden,
  serveFromMinute: row.serve_from_minute,
  serveUntilMinute: row.serve_until_minute,
  translations: row.translations as Translations,
  dishCategory: row.dish_categories && toCategoryChoice(row.dish_categories),
  options: row.restaurant_menu_item_options.map(
    (option): MenuOption => ({
      kind: option.kind as MenuOption['kind'],
      name: option.name,
      priceDelta: Number(option.price_delta_amount),
    }),
  ),
  sortOrder: row.sort_order,
  lockNo: row.lock_no,
});
