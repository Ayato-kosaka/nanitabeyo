import { Injectable } from '@nestjs/common';
import {
  type createItemsInput,
  type DishCategoryChoice,
  type ItemsResult,
  type updateItemsInput,
} from '@shared/contracts/menus';
import {
  stockColumns,
  type StockState,
  type Translations,
  withoutStaleDrafts,
} from '@shared/domain/menu';
import type { z } from 'zod';
import type { Prisma } from '../../../../../shared/prisma/client';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { assertOwnImage } from '../media/image-intake';
import { linkedRestaurant } from '../media/photos.service';
import { categoryName, MenuReader } from './menu-reader';
import { isRenamed, MenusService, touch } from './menus.service';

/** 1 メニューの品の数 */
const MAX_ITEMS = 1000;

type NewItem = z.output<typeof createItemsInput>['items'][number];
type ItemSet = z.output<typeof updateItemsInput>['items'][number]['set'];

/** #2197 品 */
@Injectable()
export class MenuItemsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly reader: MenuReader,
    private readonly menus: MenusService,
    private readonly audit: AuditService,
  ) {}

  async create(
    store: StoreContext,
    menuId: string,
    items: readonly NewItem[],
  ): Promise<ItemsResult> {
    const restaurantId = linkedRestaurant(store);
    items.forEach((item) =>
      assertOwnImage(store.storeId, item.imagePath ?? null),
    );
    const guesses = await this.guessCategories(
      items.filter((item) => !item.dishCategoryId).map((item) => item.name),
    );
    await this.transaction.run(
      async (tx) => {
        await this.menus.find(tx, store.storeId, menuId);
        await assertSections(
          tx,
          menuId,
          items.map((item) => item.sectionId),
        );
        const { _count, _max } = await tx.restaurant_menu_items.aggregate({
          where: { menu_id: menuId, deleted_at: null },
          _count: true,
          _max: { sort_order: true },
        });
        if (_count + items.length > MAX_ITEMS)
          throw unprocessable('TOO_MANY_ROWS', 'too many items', {
            max: MAX_ITEMS,
          });
        const first = (_max.sort_order ?? -1) + 1;
        const inserted = await tx.restaurant_menu_items.createManyAndReturn({
          data: items.map((item, index) => ({
            ...toColumns(item),
            id: item.id,
            name: item.name,
            restaurant_id: restaurantId,
            menu_id: menuId,
            dish_category_id:
              item.dishCategoryId ?? guesses.get(item.name) ?? null,
            sort_order: first + index,
          })),
          skipDuplicates: true,
          select: { id: true },
        });
        const isNew = new Set(inserted.map((row) => row.id));
        await writeOptions(
          tx,
          items.filter((item) => isNew.has(item.id)),
        );
        await touch(tx, menuId);
      },
      { timeoutMs: 15_000 },
    );
    return this.read(
      store,
      menuId,
      items.map((item) => item.id),
    );
  }

  async update(
    store: StoreContext,
    changes: z.output<typeof updateItemsInput>['items'],
  ): Promise<ItemsResult> {
    changes.forEach(({ set }) =>
      assertOwnImage(store.storeId, set.imagePath ?? null),
    );
    const renamed = changes.flatMap(({ set }) =>
      set.name && set.dishCategoryId === undefined ? [set.name] : [],
    );
    const guesses = await this.guessCategories(renamed);
    const ids = changes.map((change) => change.id);
    await this.transaction.run(
      async (tx) => {
        const rows = await this.lockItems(tx, store.storeId, ids);
        const stale = changes
          .filter(
            ({ id, lockNo }) =>
              lockNo !== undefined && rows.get(id)?.lock_no !== lockNo,
          )
          .map(({ id }) => id);
        if (stale.length > 0)
          throw conflict('EDITED_BY_OTHERS', undefined, { itemIds: stale });
        for (const { set, menuIds } of sectionsByMenu(changes, rows))
          await assertSections(tx, menuIds, set);

        for (const [columns, group] of groupBySet(changes)) {
          await tx.restaurant_menu_items.updateMany({
            where: { id: { in: group.map((change) => change.id) } },
            data: {
              ...columns,
              updated_at: new Date(),
              lock_no: { increment: 1 },
            },
          });
        }
        for (const { id, set } of changes) {
          const guess = set.name && guesses.get(set.name);
          // 店が選んだ料理の種類は、名前を直しても変えない
          if (guess && !rows.get(id)?.dish_category_id)
            await tx.restaurant_menu_items.update({
              where: { id },
              data: { dish_category_id: guess },
              select: { id: true },
            });
          const before = rows.get(id);
          if (before && isRenamed(before, set))
            await tx.restaurant_menu_items.update({
              where: { id },
              data: {
                translations: withoutStaleDrafts(
                  before.translations,
                  set.translations,
                ),
              },
              select: { id: true },
            });
        }
        const withOptions = changes.flatMap(({ id, set }) =>
          set.options ? [{ id, options: set.options }] : [],
        );
        await tx.restaurant_menu_item_options.deleteMany({
          where: { menu_item_id: { in: withOptions.map((item) => item.id) } },
        });
        await writeOptions(tx, withOptions);
        const menuIds = [...new Set([...rows.values()].map((r) => r.menu_id))];
        for (const menuId of menuIds) await touch(tx, menuId);
        if (changes.length > 1) {
          await this.record(tx, store, 'menu_item.bulk_changed', menuIds[0], {
            count: changes.length,
            fields: [
              ...new Set(changes.flatMap(({ set }) => Object.keys(set))),
            ],
          });
        }
      },
      { timeoutMs: 15_000 },
    );
    const serviceDate = await this.reader.serviceDate(store);
    return { items: await this.reader.items(ids, serviceDate) };
  }

  async setStock(
    store: StoreContext,
    itemIds: readonly string[],
    state: StockState,
  ): Promise<ItemsResult> {
    const serviceDate = await this.reader.serviceDate(store);
    const { isAvailable, soldOutOn } = stockColumns(state, serviceDate);
    await this.transaction.run(async (tx) => {
      const rows = await this.lockItems(tx, store.storeId, itemIds);
      await tx.restaurant_menu_items.updateMany({
        where: { id: { in: [...rows.keys()] } },
        // 品の版は進めない。店長が値段を直している最中でも、その保存を断らせない
        data: {
          is_available: isAvailable,
          sold_out_on: soldOutOn ? new Date(soldOutOn) : null,
        },
      });
      for (const menuId of new Set([...rows.values()].map((r) => r.menu_id)))
        await this.record(tx, store, 'menu_item.stock_changed', menuId, {
          state,
          count: rows.size,
        });
    });
    return { items: await this.reader.items(itemIds, serviceDate) };
  }

  /** 名前の候補。言葉の頭が合うもの → 途中に含むもの の順 */
  async searchCategories(query: string): Promise<DishCategoryChoice[]> {
    const rows = await this.transaction.db.$queryRaw<
      { id: string; labels: Prisma.JsonValue; label_en: string }[]
    >`
      WITH matched AS (
        SELECT dish_category_id AS id, min(strpos(surface_form, lower(${query}))) AS place,
          min(char_length(surface_form)) AS length
        FROM dish_category_variants WHERE strpos(surface_form, lower(${query})) > 0
        GROUP BY dish_category_id
      )
      SELECT category.id, category.labels, category.label_en
      FROM matched JOIN dish_categories category USING (id)
      ORDER BY (matched.place = 1) DESC, matched.length, category.id
      LIMIT 20`;
    return rows.map((row) => ({ id: row.id, name: categoryName(row) }));
  }

  /**
   * 品の名前から料理の種類を当てる。付いていない品は、その料理で探した客に出ないため。
   *
   * 【設計】名前の終わりに当たったものを選ぶ（«鶏の唐揚げ» は唐揚げ）。途中だけに当たる短い言葉は、
   * 当てずに空けておく（«チーズケーキ» をチーズにしない）。店はいつでも選び直せる。
   */
  private async guessCategories(
    names: readonly string[],
  ): Promise<Map<string, string>> {
    if (names.length === 0) return new Map();
    const rows = await this.transaction.db.$queryRaw<
      { name: string; id: string }[]
    >`
      SELECT DISTINCT ON (wanted.name) wanted.name, variant.dish_category_id AS id
      FROM unnest(${[...new Set(names)]}::text[]) AS wanted(name)
      JOIN dish_category_variants variant ON char_length(variant.surface_form) >= 2
        AND (right(lower(wanted.name), char_length(variant.surface_form)) = variant.surface_form
          OR (char_length(variant.surface_form) >= 4 AND strpos(lower(wanted.name), variant.surface_form) > 0))
      ORDER BY wanted.name,
        (right(lower(wanted.name), char_length(variant.surface_form)) = variant.surface_form) DESC,
        char_length(variant.surface_form) DESC, variant.dish_category_id`;
    return new Map(rows.map((row) => [row.name, row.id]));
  }

  private async lockItems(tx: Tx, storeId: string, ids: readonly string[]) {
    const rows = await tx.$queryRaw<
      {
        id: string;
        menu_id: string;
        lock_no: number;
        dish_category_id: string | null;
        name: string;
        description: string | null;
        translations: Translations;
      }[]
    >`
      SELECT item.id, item.menu_id, item.lock_no, item.dish_category_id,
        item.name, item.description, item.translations
      FROM restaurant_menu_items item
      JOIN restaurant_menus menu ON menu.id = item.menu_id
        AND menu.owner_store_id = ${storeId}::uuid AND menu.deleted_at IS NULL
      WHERE item.id = ANY(${[...ids]}::uuid[])
      ORDER BY item.id FOR UPDATE OF item`;
    if (rows.length !== new Set(ids).size) throw notFound('NOT_FOUND');
    return new Map(rows.map((row) => [row.id, row]));
  }

  private async read(
    store: StoreContext,
    menuId: string,
    ids: readonly string[],
  ): Promise<ItemsResult> {
    const items = await this.reader.items(
      ids,
      await this.reader.serviceDate(store),
    );
    // 送り直しの id が、ほかのメニューの品だったとき
    if (items.some((item) => item.menuId !== menuId))
      throw notFound('NOT_FOUND');
    return { items: items.sort((a, b) => a.sortOrder - b.sortOrder) };
  }

  private record = (
    tx: Tx,
    store: StoreContext,
    action: string,
    menuId: string,
    detail: Record<string, string | number | string[]>,
  ) =>
    this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'menu',
      targetId: menuId,
      detail,
    });
}

type Change = { id: string; set: ItemSet };

/** 同じ直し方をする品は 1 回の UPDATE にまとめる（200 品を «隠す» のに 200 回送らない） */
function groupBySet(
  changes: readonly Change[],
): [ReturnType<typeof toColumns>, Change[]][] {
  const groups = new Map<string, [ReturnType<typeof toColumns>, Change[]]>();
  for (const change of changes) {
    const { options: _options, ...set } = change.set;
    const key = JSON.stringify(set);
    const group = groups.get(key) ?? [toColumns(set), []];
    group[1].push(change);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** 移す先の区分ごとに、その品のメニュー */
function sectionsByMenu(
  changes: readonly Change[],
  rows: ReadonlyMap<string, { menu_id: string }>,
): { menuIds: string; set: (string | null | undefined)[] }[] {
  const byMenu = new Map<string, Set<string>>();
  for (const { id, set } of changes) {
    if (!set.sectionId) continue;
    const menuId = rows.get(id)?.menu_id as string;
    byMenu.set(menuId, (byMenu.get(menuId) ?? new Set()).add(set.sectionId));
  }
  return [...byMenu].map(([menuIds, set]) => ({ menuIds, set: [...set] }));
}

async function assertSections(
  tx: Tx,
  menuId: string,
  sectionIds: readonly (string | null | undefined)[],
): Promise<void> {
  const ids = [...new Set(sectionIds.filter((id): id is string => !!id))];
  if (ids.length === 0) return;
  const found = await tx.restaurant_menu_sections.count({
    where: { menu_id: menuId, id: { in: ids } },
  });
  if (found !== ids.length) throw notFound('NOT_FOUND');
}

async function writeOptions(
  tx: Tx,
  items: readonly Pick<NewItem, 'id' | 'options'>[],
): Promise<void> {
  await tx.restaurant_menu_item_options.createMany({
    data: items.flatMap((item) =>
      (item.options ?? []).map((option, index) => ({
        menu_item_id: item.id,
        kind: option.kind,
        name: option.name,
        price_delta_amount: option.priceDelta,
        sort_order: index,
      })),
    ),
  });
}

/** 送られてきた項目だけの列。undefined は «直さない» */
const toColumns = (set: ItemSet) => ({
  section_id: set.sectionId,
  name: set.name,
  description: set.description,
  price_amount: set.priceAmount,
  takeout_price_amount: set.takeoutPriceAmount,
  delivery_price_amount: set.deliveryPriceAmount,
  price_includes_tax: set.priceIncludesTax,
  is_alcohol: set.isAlcohol,
  price_note: set.priceNote,
  image_path: set.imagePath,
  allergen_status: set.allergenStatus,
  allergens: set.allergens,
  may_contain: set.mayContain,
  allergen_checked_at:
    set.allergenStatus === undefined
      ? undefined
      : set.allergenStatus === 'unchecked'
        ? null
        : new Date(),
  labels: set.labels,
  is_signature: set.isSignature,
  is_hidden: set.isHidden,
  serve_from_minute: set.serveFromMinute,
  serve_until_minute: set.serveUntilMinute,
  translations: set.translations,
  dish_category_id: set.dishCategoryId,
  deleted_at:
    set.isDeleted === undefined ? undefined : set.isDeleted ? new Date() : null,
});
