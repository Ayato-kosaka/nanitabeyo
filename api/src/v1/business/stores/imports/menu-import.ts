import { Injectable } from '@nestjs/common';
import type {
  CurrentTarget,
  ExistingMenuItem,
  ImportedMenuItem,
  RevertPlan,
} from '@shared/domain/import';
import { isSameValue } from '@shared/domain/import/merge';
import type { Translations } from '@shared/domain/menu';
import type { Prisma } from '../../../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../../../core/business';
import { uuidFrom } from '../../../../core/business/content-hash';
import { linkedRestaurant } from '../../media/photos.service';
import { MenuItemsService } from '../../menus/menu-items.service';
import { lockMenus } from '../../menus/menu-publisher';
import { PUBLISHED_OR_SCHEDULED } from '../../menus/menus.service';
import {
  type Applied,
  createdIdOf,
  type ImportStore,
  type RunningJob,
  toRowData,
  uuids,
  type WriteAction,
} from './import-rows';
import type { ImportWriter, RevertingJob } from './import-target';

type Action = WriteAction<ImportedMenuItem>;
type ItemColumns = Prisma.restaurant_menu_itemsUncheckedUpdateInput;
/** 品目を入れるメニューと区分。`isShown` は、公開中か公開予約中のメニュー */
type Place = { menuId: string; sectionId: string | null; isShown: boolean };
const DEFAULT_MENU = '取り込んだメニュー';

/**
 * #2194 メニューの取り込み。新しいメニューは下書きとして作る。公開は、店舗が内容を確かめてから行う。
 * 同じ名前のメニューがあれば、その中へ追加する。
 *
 * 【設計】#2247 取り込みによって、確認前の品目をお客様に表示しない。
 * - 公開中・公開予約中のメニューに追加する品目は、非公開で登録する。
 * - 料理カテゴリーの無い品目は、ファイルで表示に変更していても、そのメニューでは非公開のまま残す
 *   （画面からの編集では `MENU_NEEDS_CATEGORY` になる変更にあたる）。取り消しで元に戻すときも同じ。
 * - 該当した件数は結果に表示する（`ImportJobDetail.hiddenItems`）。
 */
@Injectable()
export class MenuImport implements ImportWriter {
  readonly chunkSize = 200;

  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly items: MenuItemsService,
  ) {}

  async readExisting(
    db: Tx,
    storeId: string,
    ids?: readonly string[],
  ): Promise<ExistingMenuItem[]> {
    const rows = await db.restaurant_menu_items.findMany({
      where: {
        deleted_at: null,
        restaurant_menus: { owner_store_id: storeId, deleted_at: null },
        ...(ids ? { id: { in: [...ids] } } : {}),
      },
      include: {
        restaurant_menus: { select: { name: true } },
        restaurant_menu_sections: { select: { name: true } },
        restaurant_menu_item_options: {
          where: { kind: 'size' },
          orderBy: { sort_order: 'asc' },
        },
      },
      orderBy: [{ menu_id: 'asc' }, { sort_order: 'asc' }],
    });
    return rows.map((row) => {
      const english = (row.translations as Translations).en;
      return {
        id: row.id,
        itemId: row.id,
        menuName: row.restaurant_menus.name,
        sectionName: row.restaurant_menu_sections?.name ?? null,
        name: row.name,
        nameEn: english?.name ?? null,
        description: row.description,
        descriptionEn: english?.description ?? null,
        priceAmount: amount(row.price_amount),
        takeoutPriceAmount: amount(row.takeout_price_amount),
        deliveryPriceAmount: amount(row.delivery_price_amount),
        priceIncludesTax: row.price_includes_tax,
        priceNote: row.price_note,
        isAlcohol: row.is_alcohol,
        allergenStatus:
          row.allergen_status as ImportedMenuItem['allergenStatus'],
        allergens: row.allergens,
        mayContain: row.may_contain,
        allergenCandidates: [],
        labels: row.labels,
        isSignature: row.is_signature,
        isHidden: row.is_hidden,
        sizes: row.restaurant_menu_item_options.map((option) => ({
          name: option.name,
          priceDelta: Number(option.price_delta_amount),
        })),
        sortOrder: row.sort_order,
      };
    });
  }

  async apply(job: RunningJob, actions: readonly WriteAction[]): Promise<void> {
    const rows = actions as readonly Action[];
    const restaurantId = linkedRestaurant(job.store);
    const created = rows.filter((action) => action.type === 'create');
    const categories = await this.items.guessCategories(
      created.map((action) => action.record.name),
    );
    await this.transaction.run(
      async (tx) => {
        await lockMenus(tx, job.store.storeId);
        const places = await this.preparePlaces(tx, job, restaurantId, created);
        const isKeptHidden = ({ record }: Action) =>
          places.get(placeKey(record))!.isShown && !record.isHidden;
        await tx.restaurant_menu_items.createMany({
          data: created.map((action) => {
            const { record } = action;
            const place = places.get(placeKey(record))!;
            return {
              ...(toItemColumns(
                record,
              ) as Prisma.restaurant_menu_itemsUncheckedCreateInput),
              id: createdIdOf(job.id, action.rowNo),
              name: record.name,
              is_hidden: record.isHidden || isKeptHidden(action),
              restaurant_id: restaurantId,
              menu_id: place.menuId,
              section_id: place.sectionId,
              dish_category_id: categories.get(record.name) ?? null,
              translations: toTranslations({}, record),
              sort_order: action.rowNo,
            };
          }),
        });
        await writeSizes(
          tx,
          created.map((action) => ({
            id: createdIdOf(job.id, action.rowNo),
            sizes: action.record.sizes,
          })),
        );
        const applied = await this.update(tx, job.store.storeId, rows);
        for (const action of created.filter(isKeptHidden))
          applied.set(action.rowNo, {
            patch: { ...action.record, isHidden: true },
            before: {},
            isKeptHidden: true,
          });
        await tx.import_rows.createMany({
          data: rows.map((action) =>
            toRowData(job.id, action, applied.get(action.rowNo)),
          ),
        });
      },
      { timeoutMs: 30_000 },
    );
  }

  /** 品を入れるメニューと区分。無ければ、下書きのメニューと区分を作る */
  private async preparePlaces(
    tx: Tx,
    job: RunningJob,
    restaurantId: string,
    actions: readonly Action[],
  ): Promise<Map<string, Place>> {
    const { storeId } = job.store;
    const menus = await tx.restaurant_menus.findMany({
      where: { owner_store_id: storeId, deleted_at: null },
      orderBy: { sort_order: 'asc' },
      include: { restaurant_menu_sections: { orderBy: { sort_order: 'asc' } } },
    });
    const byName = new Map(
      menus.map((menu) => [
        menu.name,
        {
          id: menu.id,
          isShown: menu.is_published || menu.publish_at !== null,
          sections: new Map(
            menu.restaurant_menu_sections.map((row) => [row.name, row.id]),
          ),
        },
      ]),
    );
    const places = new Map<string, Place>();
    for (const { record } of actions) {
      const key = placeKey(record);
      if (places.has(key)) continue;
      const menuName = record.menuName ?? DEFAULT_MENU;
      let menu = byName.get(menuName);
      if (!menu) {
        menu = {
          id: uuidFrom('import_menu', job.id, menuName),
          isShown: false,
          sections: new Map(),
        };
        byName.set(menuName, menu);
        await tx.restaurant_menus.create({
          data: {
            id: menu.id,
            restaurant_id: restaurantId,
            owner_store_id: storeId,
            name: menuName,
            sort_order: byName.size,
          },
          select: { id: true },
        });
      }
      let sectionId: string | null = null;
      if (record.sectionName) {
        sectionId = menu.sections.get(record.sectionName) ?? null;
        if (!sectionId) {
          sectionId = uuidFrom('import_section', menu.id, record.sectionName);
          await tx.restaurant_menu_sections.create({
            data: {
              id: sectionId,
              menu_id: menu.id,
              name: record.sectionName,
              sort_order: menu.sections.size,
            },
            select: { id: true },
          });
          menu.sections.set(record.sectionName, sectionId);
        }
      }
      places.set(key, { menuId: menu.id, sectionId, isShown: menu.isShown });
    }
    return places;
  }

  private async update(
    tx: Tx,
    storeId: string,
    actions: readonly Action[],
  ): Promise<Map<number, Applied>> {
    const updates = actions.filter((action) => action.type === 'update');
    const applied = new Map<number, Applied>();
    if (updates.length === 0) return applied;
    const ids = updates.map((action) => action.targetId);
    await tx.$queryRaw`
      SELECT id FROM restaurant_menu_items WHERE id = ANY(${uuids(ids)}) ORDER BY id FOR UPDATE`;
    const current = new Map(
      (await this.readExisting(tx, storeId, ids)).map((row) => [row.id, row]),
    );
    const unshowable = await this.findUnshowable(
      tx,
      updates.map(({ targetId, patch }) => ({ id: targetId, patch })),
    );
    for (const action of updates) {
      const now = current.get(action.targetId);
      const isKeptHidden =
        now?.isHidden === true && unshowable.has(action.targetId);
      const patch: Partial<Record<string, unknown>> = {};
      const before: Partial<Record<string, unknown>> = {};
      for (const [field, value] of Object.entries(action.patch)) {
        const key = field as keyof ImportedMenuItem;
        if (!now || !isSameValue(now[key], action.before[key])) continue;
        if (key === 'isHidden' && isKeptHidden) continue;
        patch[field] = value;
        before[field] = action.before[key];
      }
      applied.set(action.rowNo, { patch, before, isKeptHidden });
      if (now) await this.write(tx, action.targetId, patch);
    }
    return applied;
  }

  /** 表示に変更しようとしている品目のうち、料理カテゴリーが無く、公開中・公開予約中のメニューにあるもの */
  private async findUnshowable(
    tx: Tx,
    changes: readonly { id: string; patch: Partial<ImportedMenuItem> }[],
  ): Promise<Set<string>> {
    const ids = changes.flatMap(({ id, patch }) =>
      patch.isHidden === false ? id : [],
    );
    if (ids.length === 0) return new Set();
    const rows = await tx.restaurant_menu_items.findMany({
      where: {
        id: { in: ids },
        dish_category_id: null,
        restaurant_menus: { is: PUBLISHED_OR_SCHEDULED },
      },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  private async write(
    tx: Tx,
    id: string,
    patch: Partial<ImportedMenuItem>,
  ): Promise<void> {
    if (Object.keys(patch).length === 0) return;
    const row = await tx.restaurant_menu_items.findUnique({
      where: { id },
      select: { translations: true },
    });
    if (!row) return;
    await tx.restaurant_menu_items.update({
      where: { id },
      data: {
        ...toItemColumns(patch),
        ...('nameEn' in patch || 'descriptionEn' in patch
          ? {
              translations: toTranslations(
                row.translations as Translations,
                patch,
              ),
            }
          : {}),
        updated_at: new Date(),
        lock_no: { increment: 1 },
      },
      select: { id: true },
    });
    if (patch.sizes) {
      await tx.restaurant_menu_item_options.deleteMany({
        where: { menu_item_id: id, kind: 'size' },
      });
      await writeSizes(tx, [{ id, sizes: patch.sizes }]);
    }
  }

  async readCurrent(
    db: Tx,
    store: ImportStore,
    created: readonly string[],
    updated: readonly string[],
  ): Promise<CurrentTarget<object>[]> {
    const ids = [...new Set([...created, ...updated])];
    const [rows, used] = await Promise.all([
      this.readExisting(db, store.storeId, ids),
      db.$queryRaw<{ id: string }[]>`
        SELECT i.id FROM unnest(${uuids(created)}) AS i(id)
        WHERE EXISTS (SELECT 1 FROM restaurant_menu_item_media m WHERE m.menu_item_id = i.id)
          OR EXISTS (SELECT 1 FROM booking.courses c WHERE c.menu_item_id = i.id)`,
    ]);
    const inUse = new Set(used.map((row) => row.id));
    return rows.map(
      ({
        id,
        itemId: _itemId,
        menuName: _menu,
        sortOrder: _order,
        allergenCandidates: _candidates,
        ...record
      }) => ({ id, record, isInUse: inUse.has(id) }),
    );
  }

  /** 品を削除し、空になった «この取り込みで作ったメニュー» も削除する */
  async remove(job: RevertingJob, ids: readonly string[]): Promise<void> {
    await this.transaction.run(async (tx) => {
      await lockMenus(tx, job.store.storeId);
      await tx.restaurant_menu_items.updateMany({
        where: { id: { in: [...ids] }, deleted_at: null },
        data: { deleted_at: new Date(), lock_no: { increment: 1 } },
      });
    });
  }

  async restore(
    job: RevertingJob,
    items: RevertPlan<ImportedMenuItem>['restore'],
  ): Promise<void> {
    await this.transaction.run(
      async (tx) => {
        await lockMenus(tx, job.store.storeId);
        const unshowable = await this.findUnshowable(tx, items);
        for (const { id, patch } of items)
          await this.write(
            tx,
            id,
            unshowable.has(id) ? { ...patch, isHidden: undefined } : patch,
          );
      },
      { timeoutMs: 30_000 },
    );
  }

  async finishRevert(job: RevertingJob): Promise<void> {
    const { db } = this.transaction;
    const rows = await db.$queryRaw<{ id: string; name: string }[]>`
      SELECT m.id, m.name FROM restaurant_menus m
      WHERE m.owner_store_id = ${job.store.storeId}::uuid AND m.deleted_at IS NULL AND NOT m.is_published
        AND NOT EXISTS (SELECT 1 FROM restaurant_menu_items i WHERE i.menu_id = m.id AND i.deleted_at IS NULL)`;
    const made = rows.filter(
      (row) => row.id === uuidFrom('import_menu', job.id, row.name),
    );
    await db.restaurant_menus.updateMany({
      where: { id: { in: made.map((row) => row.id) } },
      data: { deleted_at: new Date() },
    });
  }
}

const amount = (value: bigint | null) =>
  value === null ? null : Number(value);
const placeKey = (record: ImportedMenuItem) =>
  JSON.stringify([record.menuName, record.sectionName]);

function toTranslations(
  current: Translations,
  { nameEn, descriptionEn }: Partial<ImportedMenuItem>,
): Prisma.InputJsonObject {
  const english = { ...current.en };
  if (nameEn !== undefined) english.name = nameEn ?? undefined;
  if (descriptionEn !== undefined)
    english.description = descriptionEn ?? undefined;
  const { en: _en, ...rest } = current;
  return (
    english.name || english.description ? { ...rest, en: english } : rest
  ) as Prisma.InputJsonObject;
}

/** 取り込んだ項目 → 列。区分とメニューの移動は行わない（いまの置き場所を保つ） */
function toItemColumns(patch: Partial<ImportedMenuItem>): ItemColumns {
  return {
    name: patch.name,
    description: patch.description,
    price_amount: patch.priceAmount,
    takeout_price_amount: patch.takeoutPriceAmount,
    delivery_price_amount: patch.deliveryPriceAmount,
    price_includes_tax: patch.priceIncludesTax ?? undefined,
    price_note: patch.priceNote,
    is_alcohol: patch.isAlcohol,
    allergen_status: patch.allergenStatus,
    allergens: patch.allergens && [...patch.allergens],
    may_contain: patch.mayContain && [...patch.mayContain],
    ...(patch.allergenStatus || patch.allergens || patch.mayContain
      ? {
          allergen_checked_at:
            patch.allergenStatus === 'unchecked' ? null : new Date(),
        }
      : {}),
    labels: patch.labels && [...patch.labels],
    is_signature: patch.isSignature,
    is_hidden: patch.isHidden,
  };
}

const writeSizes = (
  tx: Tx,
  items: readonly { id: string; sizes: ImportedMenuItem['sizes'] }[],
) =>
  tx.restaurant_menu_item_options.createMany({
    data: items.flatMap(({ id, sizes }) =>
      sizes.map((size, index) => ({
        menu_item_id: id,
        kind: 'size',
        name: size.name,
        price_delta_amount: size.priceDelta,
        sort_order: index,
      })),
    ),
  });
