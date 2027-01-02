import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  type copyItemsInput,
  type createItemsInput,
  type DeletedItem,
  type ItemsResult,
  type layoutInput,
  MAX_MENU_ITEMS,
  type MenuCatalog,
  type updateItemsInput,
} from '@shared/contracts/menus';
import {
  type ServingSlot,
  stockColumns,
  type StockState,
  type Translations,
  withoutStaleDrafts,
} from '@shared/domain/menu';
import type { z } from 'zod';
import {
  type ActorContext,
  AuditService,
  badRequest,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { OutboxDispatcher } from '../../../core/ledger';
import { restoreAuthorChoices } from '../../dish-media/menu-item-links';
import { restoreAddedPosts } from '../../dish-media/store-media-writes';
import { findOrCreateDishes } from '../../dishes/find-or-create-dishes';
import {
  copyDraftPosts,
  hidePostsOfDeletedItems,
  lockPostsOfItems,
  publishDraftPosts,
} from '../content/store-posts';
import { linkedRestaurant, personOf } from '../media/photos.service';
import { lockActiveStore, type LockedStore } from '../stores/store-lock';
import { isRenamed, lockMenu } from './menu-lock';
import {
  type CheckedVideos,
  MenuMediaService,
  type MovedItem,
  type Written,
} from './menu-media.service';
import { MenuReader } from './menu-reader';

type NewItem = z.output<typeof createItemsInput>['items'][number];
type Change = z.output<typeof updateItemsInput>['items'][number];
type ItemSet = Change['set'];
type LockedItem = {
  id: string;
  lock_no: number;
  name: string;
  description: string | null;
  translations: Translations;
  dish_id: string | null;
  price_amount: bigint | null;
  lunch_price_amount: bigint | null;
  listed_from: string | null;
  listed_until: string | null;
  is_published: boolean;
  is_deleted: boolean;
};
type DishIds = ReadonlyMap<string, string>;
/** 項目を省いて登録した料理の内容（表の既定値と同じ） */
const BLANK = {
  sectionId: null,
  description: null,
  priceAmount: null,
  lunchPriceAmount: null,
  takeoutPriceAmount: null,
  deliveryPriceAmount: null,
  priceIncludesTax: true,
  isAlcohol: false,
  priceNote: null,
  media: [],
  allergenStatus: 'unchecked',
  allergens: [],
  mayContain: [],
  labels: [],
  isSignature: false,
  isPublished: false,
  listedFrom: null,
  listedUntil: null,
  servingSlots: [],
  serveFromMinute: null,
  serveUntilMinute: null,
  translations: {},
  dishCategoryId: null,
  options: [],
} satisfies Omit<Required<NewItem>, 'id' | 'name'>;
/** 料理が 500 品でも、1 回の保存で終える */
const LONG = { timeoutMs: 15_000 };

/** #2197 / #2246 料理の登録・変更・並べ替え・複製・売り切れ */
@Injectable()
export class MenuItemsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly reader: MenuReader,
    private readonly media: MenuMediaService,
    private readonly audit: AuditService,
    private readonly dispatcher: OutboxDispatcher,
  ) {}

  async list(store: StoreContext): Promise<MenuCatalog> {
    const serviceDate = await this.reader.serviceDate(store);
    const [contents, tax, pausedSlots] = await Promise.all([
      this.reader.contents(store.storeId, serviceDate),
      this.reader.tax(serviceDate),
      this.reader.pausedSlots(store),
    ]);
    return {
      ...contents,
      tax,
      serviceDate,
      pausedSlots,
      canPublish: store.isVerified,
      isLinked: store.restaurantId !== null,
    };
  }

  /**
   * #2397 応答を受信できなかった画面は、同じ ID で、内容を修正して送信し直すことがある。登録した後に変更されていなければ、
   * 送られてきた内容にする。変更・削除されていれば、上書きせずに `registeredIds` で知らせる
   */
  async create(
    store: StoreContext,
    actor: ActorContext,
    items: readonly NewItem[],
  ): Promise<ItemsResult> {
    const restaurantId = linkedRestaurant(store);
    assertCategorized(
      items.filter((item) => item.isPublished && !item.dishCategoryId),
    );
    const videos = await this.media.checkVideos(
      store,
      items.flatMap((item) => item.media ?? []),
    );
    const { written, hasRegistered, registeredIds } =
      await this.transaction.run(async (tx) => {
        const locked = await lockActiveStore(tx, store.storeId);
        await lockMenu(tx, store.storeId);
        await assertSections(
          tx,
          store.storeId,
          items.map((item) => item.sectionId),
        );
        // 応答を受信できなかった登録の送信し直しでは、登録済みの行がある
        const known = new Map(
          (
            await tx.restaurant_menu_items.findMany({
              where: {
                id: { in: items.map((item) => item.id) },
                owner_store_id: store.storeId,
              },
              select: { id: true, lock_no: true, deleted_at: true },
            })
          ).map((row) => [row.id, row]),
        );
        const sentAgain = items.filter(({ id }) => known.has(id));
        const isUntouched = ({ id }: NewItem) =>
          known.get(id)?.lock_no === 0 && known.get(id)?.deleted_at === null;
        const corrected = sentAgain.filter(isUntouched);
        const { written, hasRegistered } =
          corrected.length > 0
            ? await this.write(
                tx,
                store,
                personOf(actor),
                corrected.map(({ id, ...item }) => ({
                  id,
                  lockNo: 0,
                  // 省いた項目は、入力を消したもの。登録のときと同じく、指定なしにする
                  set: { ...BLANK, ...item },
                })),
                videos,
                { isResend: true },
              )
            : { written: [], hasRegistered: false };
        const fresh = items.filter(({ id }) => !known.has(id));
        const added = await this.insert(
          tx,
          store,
          restaurantId,
          locked,
          personOf(actor),
          fresh,
          videos,
        );
        return {
          hasRegistered,
          written: [...written, ...added],
          registeredIds: sentAgain
            .filter((item) => !isUntouched(item))
            .map(({ id }) => id),
        };
      }, LONG);
    if (hasRegistered) this.dispatcher.kick();
    await this.media.process(written);
    return {
      ...(await this.read(
        store,
        items.map((item) => item.id),
      )),
      ...(registeredIds.length > 0 && { registeredIds }),
    };
  }

  /** 料理の行・サイズ・写真と動画を加える。店舗とメニューの鍵を取った後に呼ぶ */
  private async insert(
    tx: Tx,
    store: StoreContext,
    restaurantId: string,
    locked: LockedStore,
    personId: string,
    items: readonly NewItem[],
    videos: CheckedVideos,
  ): Promise<Written[]> {
    if (items.length === 0) return [];
    const first = await this.nextOrder(tx, store.storeId, items);
    const dishIds = await findOrCreateDishes(
      tx,
      restaurantId,
      items.flatMap((item) => item.dishCategoryId ?? []),
    );
    const inserted = await tx.restaurant_menu_items.createManyAndReturn({
      data: items.map((item, index) => ({
        ...toColumns(item, dishIds),
        id: item.id,
        name: item.name,
        restaurant_id: restaurantId,
        owner_store_id: store.storeId,
        sort_order: first + index,
      })),
      skipDuplicates: true,
      select: { id: true },
    });
    const isNew = new Set(inserted.map((row) => row.id));
    const created = items.filter((item) => isNew.has(item.id));
    if (created.length === 0) return [];
    await writeOptions(tx, created);
    await this.record(tx, store, 'menu_item.created', [...isNew]);
    return this.media.sync(
      tx,
      locked,
      personId,
      created.flatMap(({ id, media }) =>
        media?.length ? { itemId: id, media } : [],
      ),
      videos,
    );
  }

  async update(
    store: StoreContext,
    actor: ActorContext,
    changes: readonly Change[],
  ): Promise<ItemsResult> {
    const videos = await this.media.checkVideos(
      store,
      changes.flatMap(({ set }) => set.media ?? []),
    );
    const ids = changes.map((change) => change.id);
    const { written, keptPostCount, hasRegistered } =
      await this.transaction.run(
        (tx) => this.write(tx, store, personOf(actor), changes, videos),
        LONG,
      );
    if (hasRegistered) this.dispatcher.kick();
    await this.media.process(written);
    return {
      ...(await this.read(store, ids)),
      ...(keptPostCount > 0 && { keptPostCount }),
    };
  }

  /**
   * 【設計】鍵は «店舗 → 投稿 → 料理の行» の順に取り、料理の変更の前の種類は、鍵を取った後の行から読む。
   * 同時に行われた削除と、料理の種類の整理の結果を使うため（古い種類で探すと、写真と投稿が移らない）。
   */
  private async write(
    tx: Tx,
    store: StoreContext,
    personId: string,
    requested: readonly Change[],
    videos: CheckedVideos,
    { isResend = false }: { isResend?: boolean } = {},
  ): Promise<{
    written: Written[];
    keptPostCount: number;
    /** 下書きの投稿を登録し、サムネイルの取得を加えたか */
    hasRegistered: boolean;
  }> {
    const locked = await lockActiveStore(tx, store.storeId);
    const withPosts = requested.filter(
      ({ set }) =>
        set.isDeleted !== undefined || set.dishCategoryId !== undefined,
    );
    if (withPosts.length > 0)
      await lockPostsOfItems(
        tx,
        locked,
        withPosts.map(({ id }) => id),
      );
    const rows = await lockItems(
      tx,
      store.storeId,
      requested.map(({ id }) => id),
    );
    assertUnchanged(requested, rows);
    // 削除済みの料理の削除（送信し直し）は、変更の無い成功とする
    const changes = requested.filter(
      ({ id, set }) => !(set.isDeleted && rows.get(id)?.is_deleted),
    );
    assertCategorized(
      changes.filter(({ id, set }) => {
        const row = rows.get(id) as LockedItem;
        const isPublished = set.isDeleted
          ? false
          : (set.isPublished ?? row.is_published);
        const hasCategory =
          set.dishCategoryId === undefined
            ? row.dish_id !== null
            : set.dishCategoryId !== null;
        return isPublished && !hasCategory;
      }),
    );
    await assertSections(
      tx,
      store.storeId,
      changes.map(({ set }) => set.sectionId),
    );
    const restored = changes.flatMap(({ id, set }) =>
      set.isDeleted === false && rows.get(id)?.is_deleted ? id : [],
    );
    await restoreAddedPosts(tx, store.storeId, restored);
    await restoreAuthorChoices(tx, store.storeId, restored);
    const categoryIds = changes.flatMap(({ set }) => set.dishCategoryId ?? []);
    const dishIds: DishIds =
      categoryIds.length > 0
        ? await findOrCreateDishes(tx, linkedRestaurant(store), categoryIds)
        : new Map();
    for (const [columns, group] of groupBySet(changes, dishIds))
      await tx.restaurant_menu_items.updateMany({
        where: { id: { in: group.map((change) => change.id) } },
        data: {
          ...columns,
          updated_at: new Date(),
          // #2397 登録の送信し直しでは版を進めない。何度送信し直しても、登録した直後と同じに扱うため
          ...(!isResend && { lock_no: { increment: 1 } }),
        },
      });
    for (const { id, set } of changes) {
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
    for (const [action, group] of actionsOf(changes))
      await this.record(
        tx,
        store,
        action,
        group.map(({ id }) => id),
        action === 'menu_item.changed' ? { fields: fieldsOf(group) } : {},
      );
    const moved = changes.flatMap(({ id, set }): MovedItem[] => {
      const to = set.dishCategoryId && dishIds.get(set.dishCategoryId);
      const from = rows.get(id)?.dish_id ?? null;
      return to && to !== from ? [{ itemId: id, from, to }] : [];
    });
    const { written, keptPostCount } = await this.media.moveToDish(
      tx,
      locked,
      moved,
    );
    const placed = await this.media.sync(
      tx,
      locked,
      personId,
      changes.flatMap(({ id, set }) =>
        set.media ? { itemId: id, media: set.media } : [],
      ),
      videos,
    );
    const deleted = changes.flatMap(({ id, set }) => (set.isDeleted ? id : []));
    await hidePostsOfDeletedItems(tx, store.storeId, deleted);
    // 料理が削除済み・種類が未設定、または投稿者が別の料理（今回削除した料理）を選択していたために、下書きに残っていた投稿
    const canPublish =
      restored.length > 0 || moved.length > 0 || deleted.length > 0;
    const hasRegistered =
      canPublish && (await publishDraftPosts(tx, locked, personId));
    return { written: [...written, ...placed], keptPostCount, hasRegistered };
  }

  /**
   * 複製は非公開で、元の料理の直後に入れる。写真・動画と、店舗が関連付けた投稿（下書きを含む）を引き継ぐ。
   * 投稿者による関連付けは引き継がない（投稿者が選択できる料理は、投稿 1 件に 1 つのため）
   */
  async copy(
    store: StoreContext,
    actor: ActorContext,
    copies: z.output<typeof copyItemsInput>['items'],
  ): Promise<ItemsResult> {
    await this.transaction.run(async (tx) => {
      const locked = await lockActiveStore(tx, store.storeId);
      await lockMenu(tx, store.storeId);
      await lockPostsOfItems(
        tx,
        locked,
        copies.map((copy) => copy.sourceId),
      );
      // 並び順を書き直すため、店舗の料理の全件をロックする
      await lockItems(tx, store.storeId);
      const sources = new Map(
        (
          await tx.restaurant_menu_items.findMany({
            where: {
              id: { in: copies.map((copy) => copy.sourceId) },
              owner_store_id: store.storeId,
              deleted_at: null,
            },
            include: {
              restaurant_menu_item_options: true,
              restaurant_menu_item_media: {
                where: { kind: { not: 'author_post' } },
              },
            },
          })
        ).map((row) => [row.id, row]),
      );
      if (copies.some((copy) => !sources.has(copy.sourceId)))
        throw notFound('NOT_FOUND');
      await this.nextOrder(tx, store.storeId, copies);
      const now = new Date();
      const inserted = await tx.restaurant_menu_items.createManyAndReturn({
        data: copies.map(({ sourceId, id }) => {
          const {
            restaurant_menu_item_options: _options,
            restaurant_menu_item_media: _media,
            ...row
          } = sources.get(sourceId) as NonNullable<
            ReturnType<typeof sources.get>
          >;
          return {
            ...row,
            translations: row.translations ?? {},
            id,
            is_published: false,
            created_at: now,
            updated_at: now,
            lock_no: 0,
          };
        }),
        skipDuplicates: true,
        select: { id: true },
      });
      const isNew = new Set(inserted.map((row) => row.id));
      const created = copies.filter((copy) => isNew.has(copy.id));
      if (created.length === 0) return;
      await tx.restaurant_menu_item_options.createMany({
        data: created.flatMap(({ sourceId, id }) =>
          (sources.get(sourceId)?.restaurant_menu_item_options ?? []).map(
            (row) => ({
              ...row,
              translations: row.translations ?? {},
              id: randomUUID(),
              menu_item_id: id,
            }),
          ),
        ),
      });
      await tx.restaurant_menu_item_media.createMany({
        data: created.flatMap(({ sourceId, id }) =>
          (sources.get(sourceId)?.restaurant_menu_item_media ?? []).map(
            (row) => ({ ...row, menu_item_id: id, linked_by: personOf(actor) }),
          ),
        ),
      });
      await copyDraftPosts(tx, store.storeId, created);
      await tx.$executeRaw`
        WITH copy AS (
          SELECT * FROM unnest(${created.map((copy) => copy.id)}::uuid[],
            ${created.map((copy) => copy.sourceId)}::uuid[]) AS copy(id, source_id)
        ), placed AS (
          SELECT item.id, row_number() OVER (PARTITION BY item.section_id
            ORDER BY place.sort_order, place.created_at, place.id, copy.id IS NOT NULL, item.id) - 1 AS position
          FROM restaurant_menu_items item
          LEFT JOIN copy ON copy.id = item.id
          JOIN restaurant_menu_items place ON place.id = COALESCE(copy.source_id, item.id)
          WHERE item.owner_store_id = ${store.storeId}::uuid AND item.deleted_at IS NULL
        )
        UPDATE restaurant_menu_items SET sort_order = placed.position
        FROM placed WHERE restaurant_menu_items.id = placed.id`;
      await this.record(tx, store, 'menu_item.copied', [...isNew]);
    }, LONG);
    return this.read(
      store,
      copies.map((copy) => copy.id),
    );
  }

  async setStock(
    store: StoreContext,
    itemIds: readonly string[],
    state: StockState,
    /** 変更する時間帯。null は昼と夜の両方 */
    slot: ServingSlot | null,
  ): Promise<ItemsResult> {
    const serviceDate = await this.reader.serviceDate(store);
    const columns = stockColumns(state, serviceDate, slot);
    await this.transaction.run(async (tx) => {
      const rows = await lockItems(tx, store.storeId, itemIds);
      if ([...rows.values()].some((row) => row.is_deleted))
        throw notFound('NOT_FOUND');
      await tx.restaurant_menu_items.updateMany({
        where: { id: { in: [...rows.keys()] } },
        // 料理の版は進めない。店長が価格を編集している間でも、その保存を拒否しない
        data: {
          is_available: columns.isAvailable,
          lunch_sold_out_on: toDate(columns.lunchSoldOutOn),
          dinner_sold_out_on: toDate(columns.dinnerSoldOutOn),
        },
      });
      await this.record(tx, store, 'menu_item.stock_changed', itemIds, {
        state,
        ...(slot && { slot }),
      });
    });
    return {
      items: await this.reader.items(store.storeId, itemIds, serviceDate),
    };
  }

  async layout(
    store: StoreContext,
    input: z.output<typeof layoutInput>,
  ): Promise<void> {
    const groups = input.groups ?? [];
    await this.transaction.run(async (tx) => {
      await lockMenu(tx, store.storeId);
      // 並べ替えている間に、ほかの担当者が見出しを削除した場合は拒否する
      await assertSections(
        tx,
        store.storeId,
        groups.map((group) => group.sectionId),
      );
      if (input.sectionIds)
        await tx.$executeRaw`
          UPDATE restaurant_menu_sections SET sort_order = wanted.position - 1
          FROM unnest(${input.sectionIds}::uuid[]) WITH ORDINALITY AS wanted(id, position)
          WHERE restaurant_menu_sections.id = wanted.id
            AND restaurant_menu_sections.owner_store_id = ${store.storeId}::uuid`;
      const rows = groups.flatMap((group) =>
        group.itemIds.map((id, index) => ({
          id,
          sectionId: group.sectionId,
          index,
        })),
      );
      if (rows.length === 0) return;
      await lockItems(tx, store.storeId);
      await tx.$executeRaw`
        UPDATE restaurant_menu_items SET section_id = wanted.section_id, sort_order = wanted.sort_order
        FROM unnest(${rows.map((row) => row.id)}::uuid[], ${rows.map((row) => row.sectionId)}::uuid[],
          ${rows.map((row) => row.index)}::int[]) AS wanted(id, section_id, sort_order)
        WHERE restaurant_menu_items.id = wanted.id
          AND restaurant_menu_items.owner_store_id = ${store.storeId}::uuid`;
    });
  }

  deletedItems(store: StoreContext): Promise<DeletedItem[]> {
    return this.reader.deletedItems(store.storeId);
  }

  private async read(
    store: StoreContext,
    ids: readonly string[],
  ): Promise<ItemsResult> {
    const serviceDate = await this.reader.serviceDate(store);
    return { items: await this.reader.items(store.storeId, ids, serviceDate) };
  }

  /** 末尾の並び順。件数の上限も確かめる。再送した ID は数えない */
  private async nextOrder(
    tx: Tx,
    storeId: string,
    added: readonly { id: string }[],
  ): Promise<number> {
    const { _count, _max } = await tx.restaurant_menu_items.aggregate({
      where: {
        owner_store_id: storeId,
        deleted_at: null,
        id: { notIn: added.map((item) => item.id) },
      },
      _count: true,
      _max: { sort_order: true },
    });
    if (_count + added.length > MAX_MENU_ITEMS)
      throw unprocessable('TOO_MANY_ROWS', 'too many items', {
        max: MAX_MENU_ITEMS,
      });
    return (_max.sort_order ?? -1) + 1;
  }

  /** 1 件の操作は、どの料理かを履歴に残す。まとめて行った操作は件数を残す */
  private record = (
    tx: Tx,
    store: StoreContext,
    action: string,
    ids: readonly string[],
    detail: Record<string, string | string[]> = {},
  ) =>
    this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'menu_item',
      targetId: ids.length === 1 ? ids[0] : null,
      detail: { ...detail, dishCount: ids.length },
    });
}

/** 料理を ID の順にロックする。削除した料理も含む。ids を省略すると、店舗の全件 */
async function lockItems(
  tx: Tx,
  storeId: string,
  ids?: readonly string[],
): Promise<Map<string, LockedItem>> {
  const rows = await tx.$queryRaw<LockedItem[]>`
    SELECT id, lock_no, name, description, translations, dish_id, price_amount, lunch_price_amount, listed_from::text, listed_until::text,
      is_published, deleted_at IS NOT NULL AS is_deleted
    FROM restaurant_menu_items
    WHERE owner_store_id = ${storeId}::uuid AND (${!ids} OR id = ANY(${[...(ids ?? [])]}::uuid[]))
    ORDER BY id FOR UPDATE`;
  if (ids && rows.length !== new Set(ids).size) throw notFound('NOT_FOUND');
  return new Map(rows.map((row) => [row.id, row]));
}

/** ほかの担当者の変更・削除と、保存済みの日付・価格との組み合わせを確かめる */
function assertUnchanged(
  changes: readonly Change[],
  rows: ReadonlyMap<string, LockedItem>,
): void {
  const stale: string[] = [];
  const reversed: string[] = [];
  const lunchOnly: string[] = [];
  for (const { id, lockNo, set } of changes) {
    const row = rows.get(id) as LockedItem;
    // 削除した料理が受け付けるのは、取り消しを含む変更と、削除の送信し直しだけ。種類だけを変えると、取り消した後に、
    // 料理と、店舗が追加した投稿が、別の種類に分かれる
    if (
      row.is_deleted &&
      set.isDeleted !== false &&
      !(set.isDeleted && Object.keys(set).length === 1)
    )
      throw notFound('NOT_FOUND');
    if (lockNo !== undefined && row.lock_no !== lockNo) stale.push(id);
    const from =
      set.listedFrom === undefined ? row.listed_from : set.listedFrom;
    const until =
      set.listedUntil === undefined ? row.listed_until : set.listedUntil;
    if (from && until && from > until) reversed.push(id);
    const price =
      set.priceAmount === undefined ? row.price_amount : set.priceAmount;
    const lunch =
      set.lunchPriceAmount === undefined
        ? row.lunch_price_amount
        : set.lunchPriceAmount;
    if (price === null && lunch !== null) lunchOnly.push(id);
  }
  if (stale.length > 0)
    throw conflict('EDITED_BY_OTHERS', undefined, { itemIds: stale });
  if (reversed.length > 0)
    throw badRequest('VALIDATION_ERROR', 'date_order', {
      itemIds: reversed,
      issues: [{ path: 'listedUntil', code: 'custom', message: 'date_order' }],
    });
  if (lunchOnly.length > 0)
    throw badRequest('VALIDATION_ERROR', 'lunch_price_alone', {
      itemIds: lunchOnly,
      issues: [
        {
          path: 'lunchPriceAmount',
          code: 'custom',
          message: 'lunch_price_alone',
        },
      ],
    });
}

/** 公開する料理には、料理の種類が必要（表の CHECK 制約）。どの料理かを画面に示すため、保存の前に確かめる */
function assertCategorized(uncategorized: readonly { id: string }[]): void {
  if (uncategorized.length > 0)
    throw unprocessable('MENU_NEEDS_CATEGORY', undefined, {
      itemIds: uncategorized.map(({ id }) => id),
    });
}

/** 同じ変更をする料理は、1 回の UPDATE にまとめる（200 品の公開を 200 回に分けない） */
function groupBySet(
  changes: readonly Change[],
  dishIds: DishIds,
): [ReturnType<typeof toColumns>, Change[]][] {
  const groups = new Map<string, [ReturnType<typeof toColumns>, Change[]]>();
  for (const change of changes) {
    const { options: _options, media: _media, ...set } = change.set;
    const key = JSON.stringify(set);
    const group = groups.get(key) ?? [toColumns(set, dishIds), []];
    group[1].push(change);
    groups.set(key, group);
  }
  return [...groups.values()];
}

/** 履歴に残す操作ごとに料理を分ける。公開・削除は、ほかの項目の変更と区別して残す */
function actionsOf(changes: readonly Change[]): [string, Change[]][] {
  const actions: [string, (set: ItemSet) => boolean][] = [
    ['menu_item.deleted', (set) => set.isDeleted === true],
    ['menu_item.restored', (set) => set.isDeleted === false],
    ['menu_item.published', (set) => set.isPublished === true],
    ['menu_item.unpublished', (set) => set.isPublished === false],
    ['menu_item.changed', (set) => fieldsOf([{ set }]).length > 0],
  ];
  return actions.flatMap(([action, isIt]): [string, Change[]][] => {
    const group = changes.filter(({ set }) => isIt(set));
    return group.length > 0 ? [[action, group]] : [];
  });
}
const fieldsOf = (changes: readonly Pick<Change, 'set'>[]): string[] =>
  [...new Set(changes.flatMap(({ set }) => Object.keys(set)))].filter(
    (field) => field !== 'isDeleted' && field !== 'isPublished',
  );

async function assertSections(
  tx: Tx,
  storeId: string,
  sectionIds: readonly (string | null | undefined)[],
): Promise<void> {
  const ids = [...new Set(sectionIds.filter((id): id is string => !!id))];
  if (ids.length === 0) return;
  const found = await tx.restaurant_menu_sections.count({
    where: { owner_store_id: storeId, id: { in: ids } },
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
        serving_slot: option.servingSlot,
        sort_order: index,
      })),
    ),
  });
}

/** undefined は変更しない、null は指定なしにする */
const toDate = (date: string | null | undefined) =>
  date ? new Date(date) : date;
/** 送られてきた項目だけの列。undefined の列は変更しない */
const toColumns = (set: ItemSet, dishIds: DishIds) => ({
  section_id: set.sectionId,
  name: set.name,
  description: set.description,
  price_amount: set.priceAmount,
  lunch_price_amount: set.lunchPriceAmount,
  takeout_price_amount: set.takeoutPriceAmount,
  delivery_price_amount: set.deliveryPriceAmount,
  price_includes_tax: set.priceIncludesTax,
  is_alcohol: set.isAlcohol,
  price_note: set.priceNote,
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
  // 削除した料理は、復元しても公開しない
  is_published: set.isDeleted ? false : set.isPublished,
  listed_from: toDate(set.listedFrom),
  listed_until: toDate(set.listedUntil),
  serving_slots: set.servingSlots,
  serve_from_minute: set.serveFromMinute,
  serve_until_minute: set.serveUntilMinute,
  translations: set.translations,
  dish_id: set.dishCategoryId && dishIds.get(set.dishCategoryId),
  deleted_at:
    set.isDeleted === undefined ? undefined : set.isDeleted ? new Date() : null,
});
