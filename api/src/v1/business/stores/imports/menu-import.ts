import { Injectable } from '@nestjs/common';
import type {
  AppliedRow,
  CurrentTarget,
  ExistingMenuItem,
  ImportedMenuItem,
} from '@shared/domain/import';
import { isSameValue } from '@shared/domain/import/merge';
import { inheritSizeSlots } from '@shared/domain/import/sizes';
import type { ServingSlot, Translations } from '@shared/domain/menu';
import type { Prisma } from '../../../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../../../core/business';
import { uuidFrom } from '../../../../core/business/content-hash';
import { linkedRestaurant } from '../../media/photos.service';
import { lockMenu } from '../../menus/menu-lock';
import {
  hidePostsOfDeletedItems,
  lockPostsOfItems,
} from '../../content/store-posts';
import { lockActiveStore } from '../store-lock';
import {
  type Applied,
  createdIdOf,
  type ImportStore,
  type RunningJob,
  toRowData,
  uuids,
  type WriteAction,
} from './import-rows';
import {
  type ImportWriter,
  planRevertOf,
  type RevertingJob,
  type SettleReverted,
} from './import-target';

type Action = WriteAction<ImportedMenuItem>;
type ItemColumns = Prisma.restaurant_menu_itemsUncheckedUpdateInput;
type SectionOf = (name: string | null) => string | null;
/** 取り消しのために残したサイズには、取り込みの前の時間帯が付く。取り込む表のサイズには付かない */
type RestoredSize = ImportedMenuItem['sizes'][number] & {
  servingSlot?: ServingSlot | null;
};
/** 昼と夜の価格。片方だけを変えると、もう片方の意味が変わるため、必ず一緒に扱う */
const PRICE_PAIR = ['priceAmount', 'lunchPriceAmount'] as const;

/**
 * #2194 / #2246 料理の取り込み。新しい料理は非公開で登録し、公開は、店舗が内容を確認してから行う。
 *
 * 【設計】取り込みによって、確認前の料理をお客様に表示しない。
 * - 新しい料理は、ファイルで公開を指定していても非公開で登録する。
 * - 料理の種類が未設定の料理は、ファイルで公開へ変更していても非公開のまま残す（画面からの編集では
 *   `MENU_NEEDS_CATEGORY` になる変更にあたる）。取り消しで元に戻すときも同じ。
 * - 該当した件数は結果に表示する（`ImportJobDetail.unpublishedItems`）。
 */
@Injectable()
export class MenuImport implements ImportWriter {
  readonly chunkSize = 200;
  readonly revertTogether = [PRICE_PAIR];

  constructor(private readonly transaction: BusinessTransaction) {}

  async readExisting(
    db: Tx,
    storeId: string,
    ids?: readonly string[],
  ): Promise<ExistingMenuItem[]> {
    const rows = await db.restaurant_menu_items.findMany({
      where: {
        deleted_at: null,
        owner_store_id: storeId,
        ...(ids ? { id: { in: [...ids] } } : {}),
      },
      include: {
        restaurant_menu_sections: { select: { name: true } },
        restaurant_menu_item_options: {
          where: { kind: 'size' },
          orderBy: { sort_order: 'asc' },
        },
      },
      orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
    });
    return rows.map((row) => {
      const english = (row.translations as Translations).en;
      return {
        id: row.id,
        itemId: row.id,
        sectionName: row.restaurant_menu_sections?.name ?? null,
        name: row.name,
        nameEn: english?.name ?? null,
        description: row.description,
        descriptionEn: english?.description ?? null,
        priceAmount: amount(row.price_amount),
        lunchPriceAmount: amount(row.lunch_price_amount),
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
        servingSlots: row.serving_slots as ServingSlot[],
        isPublished: row.is_published,
        sizes: row.restaurant_menu_item_options.map((option) => ({
          name: option.name,
          priceDelta: Number(option.price_delta_amount),
        })),
        sizeSlots: row.restaurant_menu_item_options.map(
          (option) => option.serving_slot as ServingSlot | null,
        ),
        sortOrder: row.sort_order,
      };
    });
  }

  async apply(job: RunningJob, actions: readonly WriteAction[]): Promise<void> {
    const rows = actions as readonly Action[];
    const restaurantId = linkedRestaurant(job.store);
    const { storeId } = job.store;
    const created = rows.filter((action) => action.type === 'create');
    await this.transaction.run(
      async (tx) => {
        await lockMenu(tx, storeId);
        const sectionOf = await this.ensureSections(
          tx,
          job,
          rows.map((action) => {
            if (action.type === 'create') return action.record.sectionName;
            // 変更しない行の見出しは作成しない（店舗の値を残した場合に、使用しない見出しが増える）
            return action.type === 'update' ? action.patch.sectionName : null;
          }),
        );
        const last = await tx.restaurant_menu_items.aggregate({
          where: { owner_store_id: storeId },
          _max: { sort_order: true },
        });
        const first = (last._max.sort_order ?? -1) + 1;
        await tx.restaurant_menu_items.createMany({
          data: created.map(({ record, rowNo }, index) => ({
            ...(toItemColumns(
              record,
            ) as Prisma.restaurant_menu_itemsUncheckedCreateInput),
            id: createdIdOf(job.id, rowNo),
            name: record.name,
            is_published: false,
            restaurant_id: restaurantId,
            owner_store_id: storeId,
            section_id: sectionOf(record.sectionName),
            translations: toTranslations({}, record),
            sort_order: first + index,
          })),
        });
        await writeSizes(
          tx,
          created.map((action) => ({
            id: createdIdOf(job.id, action.rowNo),
            sizes: action.record.sizes,
          })),
        );
        const applied = await this.update(tx, storeId, rows, sectionOf);
        for (const action of created)
          applied.set(action.rowNo, {
            patch: { ...action.record, isPublished: false },
            before: {},
            isKeptUnpublished: true,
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

  /** 見出しの名前から ID を返す関数。店舗に無い見出しは作成する */
  private async ensureSections(
    tx: Tx,
    job: Pick<RunningJob, 'id' | 'store'>,
    names: readonly (string | null | undefined)[],
  ): Promise<SectionOf> {
    const restaurantId = linkedRestaurant(job.store);
    const sections = await tx.restaurant_menu_sections.findMany({
      where: { owner_store_id: job.store.storeId },
      select: { id: true, name: true, sort_order: true },
    });
    const idOf = new Map(sections.map((row) => [row.name, row.id]));
    const added = [...new Set(names)].flatMap((name) =>
      name && !idOf.has(name)
        ? { id: uuidFrom('import_section', job.id, name), name }
        : [],
    );
    const first = Math.max(-1, ...sections.map((row) => row.sort_order)) + 1;
    // この取り込みで作成した見出しの名前を、店舗が後から変更していることがある。同じ ID の見出しをそのまま使う
    await tx.restaurant_menu_sections.createMany({
      data: added.map(({ id, name }, index) => ({
        id,
        name,
        restaurant_id: restaurantId,
        owner_store_id: job.store.storeId,
        sort_order: first + index,
      })),
      skipDuplicates: true,
    });
    for (const { id, name } of added) idOf.set(name, id);
    return (name) => (name ? idOf.get(name)! : null);
  }

  private async update(
    tx: Tx,
    storeId: string,
    actions: readonly Action[],
    sectionOf: SectionOf,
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
    const uncategorized = await this.findUncategorized(
      tx,
      updates.map(({ targetId, patch }) => ({ id: targetId, patch })),
    );
    for (const action of updates) {
      const now = current.get(action.targetId);
      const isKeptUnpublished =
        now?.isPublished === false && uncategorized.has(action.targetId);
      const patch: Partial<Record<string, unknown>> = {};
      const before: Partial<Record<string, unknown>> = {};
      const kept: string[] = [];
      const isEdited = (key: string) =>
        !now ||
        (key in action.patch &&
          !isSameValue(
            now[key as keyof ImportedMenuItem],
            action.before[key as keyof ImportedMenuItem],
          ));
      const isPriceEdited = PRICE_PAIR.some(isEdited);
      for (const [field, value] of Object.entries(action.patch)) {
        const key = field as keyof ImportedMenuItem;
        if (key === 'isPublished' && isKeptUnpublished) continue;
        if (isEdited(key) || (isPriceEdited && isPriceField(key))) {
          kept.push(field);
          continue;
        }
        patch[field] = value;
        before[field] = action.before[key];
      }
      // #2397 取り込みで無くなるサイズの時間帯は、ここでしか残せない（表に時間帯の列が無い）
      if (now && patch.sizes)
        before.sizes = now.sizes.map((size, index) => ({
          ...size,
          servingSlot: now.sizeSlots?.[index] ?? null,
        }));
      if (now && Object.keys(patch).some(isPriceField))
        for (const key of PRICE_PAIR) {
          patch[key] ??= key in patch ? null : now[key];
          before[key] = now[key];
        }
      applied.set(action.rowNo, { patch, before, isKeptUnpublished, kept });
      if (now) await this.write(tx, action.targetId, patch, sectionOf);
    }
    return applied;
  }

  /** 公開へ変更しようとしている料理のうち、料理の種類が未設定のもの */
  private async findUncategorized(
    tx: Tx,
    changes: readonly { id: string; patch: Partial<ImportedMenuItem> }[],
  ): Promise<Set<string>> {
    const ids = changes.flatMap(({ id, patch }) =>
      patch.isPublished === true ? id : [],
    );
    if (ids.length === 0) return new Set();
    const rows = await tx.restaurant_menu_items.findMany({
      where: { id: { in: ids }, dish_id: null },
      select: { id: true },
    });
    return new Set(rows.map((row) => row.id));
  }

  private async write(
    tx: Tx,
    id: string,
    patch: Partial<ImportedMenuItem>,
    sectionOf: SectionOf,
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
        ...(patch.sectionName === undefined
          ? {}
          : { section_id: sectionOf(patch.sectionName) }),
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
      const where = { menu_item_id: id, kind: 'size' };
      const sizes = await tx.restaurant_menu_item_options.findMany({
        where,
        orderBy: { sort_order: 'asc' },
        select: { name: true, serving_slot: true },
      });
      // 表に無い項目（選べる時間帯）は、登録済みのサイズから引き継ぐ
      const inherited = inheritSizeSlots(
        patch.sizes,
        sizes.map((row) => ({
          name: row.name,
          servingSlot: row.serving_slot as ServingSlot | null,
        })),
      );
      // 確認した後に画面で変更され、引き継ぎ先を決められない場合は、登録済みのサイズを残す
      if (!inherited) return;
      // 取り消しで戻すサイズのうち、登録されていないものは、取り込みの前の時間帯に戻す
      const names = new Set(sizes.map((row) => row.name));
      const slots = patch.sizes.map((size: RestoredSize, index) =>
        names.has(size.name) ? inherited[index] : (size.servingSlot ?? null),
      );
      await tx.restaurant_menu_item_options.deleteMany({ where });
      await writeSizes(tx, [{ id, sizes: patch.sizes, slots }]);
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
          OR EXISTS (SELECT 1 FROM business.stores s
            CROSS JOIN jsonb_array_elements(COALESCE(s.draft_links -> 'posts', '[]'::jsonb)) post
            WHERE s.id = ${store.storeId}::uuid AND post ->> 'item' = i.id::text)`,
    ]);
    const inUse = new Set(used.map((row) => row.id));
    return rows.map(
      ({
        id,
        itemId: _itemId,
        sortOrder: _order,
        sizeSlots: _slots,
        allergenCandidates: _candidates,
        ...record
      }) => ({ id, record, isInUse: inUse.has(id) }),
    );
  }

  async revert(
    job: RevertingJob,
    rows: readonly AppliedRow<object>[],
    settle: SettleReverted,
  ): Promise<void> {
    const { storeId } = job.store;
    const ids = [...new Set(rows.map((row) => row.targetId))];
    const created = rows.flatMap((row) =>
      row.type === 'created' ? row.targetId : [],
    );
    await this.transaction.run(
      async (tx) => {
        // 画面からの削除と同じ順に鍵を取る。店舗の編集は、この鍵を待つ
        const store =
          created.length > 0 ? await lockActiveStore(tx, storeId) : null;
        await lockMenu(tx, storeId);
        if (store) await lockPostsOfItems(tx, store, created);
        await tx.$queryRaw`
          SELECT id FROM restaurant_menu_items WHERE id = ANY(${uuids(ids)}) ORDER BY id FOR UPDATE`;
        const plan = await planRevertOf(tx, this, job, rows);
        await this.remove(tx, storeId, plan.removeIds);
        await this.restore(tx, job, plan.restore);
        await settle(tx, ids, plan.keep);
      },
      { timeoutMs: 30_000 },
    );
  }

  /** 削除した料理は必ず非公開にする（表の CHECK 制約）。付いている投稿も外す */
  private async remove(
    tx: Tx,
    storeId: string,
    ids: readonly string[],
  ): Promise<void> {
    if (ids.length === 0) return;
    await tx.restaurant_menu_items.updateMany({
      where: { id: { in: [...ids] }, deleted_at: null },
      data: {
        deleted_at: new Date(),
        is_published: false,
        lock_no: { increment: 1 },
      },
    });
    await hidePostsOfDeletedItems(tx, storeId, ids);
  }

  private async restore(
    tx: Tx,
    job: RevertingJob,
    items: readonly { id: string; patch: Partial<ImportedMenuItem> }[],
  ): Promise<void> {
    if (items.length === 0) return;
    const uncategorized = await this.findUncategorized(tx, items);
    const sectionOf = await this.ensureSections(
      tx,
      job,
      items.map(({ patch }) => patch.sectionName),
    );
    for (const { id, patch } of items)
      await this.write(
        tx,
        id,
        uncategorized.has(id) ? { ...patch, isPublished: undefined } : patch,
        sectionOf,
      );
  }

  /** この取り込みで作成し、料理が無くなった見出しを削除する */
  async finishRevert(job: RevertingJob): Promise<void> {
    await this.transaction.run(async (tx) => {
      await lockMenu(tx, job.store.storeId);
      const rows = await tx.restaurant_menu_sections.findMany({
        where: {
          owner_store_id: job.store.storeId,
          restaurant_menu_items: { none: { deleted_at: null } },
        },
        select: { id: true, name: true },
      });
      const made = rows.filter(
        (row) => row.id === uuidFrom('import_section', job.id, row.name),
      );
      await tx.restaurant_menu_sections.deleteMany({
        where: { id: { in: made.map((row) => row.id) } },
      });
    });
  }
}

const isPriceField = (key: string) => PRICE_PAIR.some((field) => field === key);
const amount = (value: bigint | null) =>
  value === null ? null : Number(value);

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

/** 取り込んだ項目 → 列。見出しは名前から ID を求めるため、ここでは扱わない */
function toItemColumns(patch: Partial<ImportedMenuItem>): ItemColumns {
  return {
    name: patch.name,
    description: patch.description,
    price_amount: patch.priceAmount,
    lunch_price_amount: patch.lunchPriceAmount,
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
    serving_slots: patch.servingSlots && [...patch.servingSlots],
    is_published: patch.isPublished,
  };
}

const writeSizes = (
  tx: Tx,
  items: readonly {
    id: string;
    sizes: ImportedMenuItem['sizes'];
    /** sizes と同じ順の、選べる時間帯。新しい料理では、料理と同じ時間帯（null）とする */
    slots?: readonly (ServingSlot | null)[];
  }[],
) =>
  tx.restaurant_menu_item_options.createMany({
    data: items.flatMap(({ id, sizes, slots }) =>
      sizes.map((size, index) => ({
        menu_item_id: id,
        kind: 'size',
        name: size.name,
        price_delta_amount: size.priceDelta,
        serving_slot: slots?.[index] ?? null,
        sort_order: index,
      })),
    ),
  });
