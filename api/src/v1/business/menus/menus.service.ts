import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  type copyMenuInput,
  type createMenuInput,
  type DeletedItem,
  type layoutInput,
  MAX_MENUS,
  type MenuDetail,
  type MenuList,
  type MenuSummary,
  type PublishMenuResult,
  type updateMenuInput,
  type updateSectionInput,
} from '@shared/contracts/menus';
import {
  isOnePerKind,
  type MenuKind,
  type MenuSection,
  type Translations,
  withoutStaleDrafts,
} from '@shared/domain/menu';
import type { z } from 'zod';
import {
  AuditService,
  badRequest,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import type { Prisma } from '../../../../../shared/prisma/client';
import { linkedRestaurant } from '../media/photos.service';
import { lockMenus, MenuPublisher } from './menu-publisher';
import { MenuReader, toSection } from './menu-reader';

const YEAR_MS = 366 * 86_400_000;
/** お客様に表示する品目のうち、料理カテゴリーが未設定のもの */
export const UNCATEGORIZED = {
  deleted_at: null,
  is_hidden: false,
  dish_category_id: null,
} as const;
/** 公開中か公開予約中のメニュー。ここに追加した品目は、公開の操作を経ずにお客様に表示される */
export const PUBLISHED_OR_SCHEDULED = {
  OR: [{ is_published: true }, { publish_at: { not: null } }],
} satisfies Prisma.restaurant_menusWhereInput;

/** #2197 メニュー・区分・公開。品は MenuItemsService */
@Injectable()
export class MenusService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly reader: MenuReader,
    private readonly publisher: MenuPublisher,
    private readonly audit: AuditService,
  ) {}

  async list(store: StoreContext): Promise<MenuList> {
    await this.publisher.publishDue(store.storeId);
    return {
      menus: await this.reader.summaries(
        this.transaction.db,
        store.storeId,
        await this.reader.serviceDate(store),
      ),
      canPublish: store.isVerified,
      isLinked: store.restaurantId !== null,
    };
  }

  async detail(store: StoreContext, menuId: string): Promise<MenuDetail> {
    await this.publisher.publishDue(store.storeId);
    const serviceDate = await this.reader.serviceDate(store);
    const menu = await this.reader.summary(
      this.transaction.db,
      store.storeId,
      serviceDate,
      menuId,
    );
    const [{ sections, items }, tax, replaces] = await Promise.all([
      this.reader.contents([menuId], serviceDate),
      this.reader.tax(serviceDate),
      this.findReplaced(store.storeId, menu),
    ]);
    return {
      menu,
      sections: sections.map(({ menuId: _menuId, ...section }) => section),
      items,
      tax,
      serviceDate,
      canPublish: store.isVerified,
      replaces,
    };
  }

  async create(
    store: StoreContext,
    input: z.output<typeof createMenuInput>,
  ): Promise<MenuSummary> {
    const restaurantId = linkedRestaurant(store);
    await this.transaction.run(async (tx) => {
      await lockMenus(tx, store.storeId);
      const sortOrder = await this.nextOrder(tx, store.storeId);
      const { count } = await tx.restaurant_menus.createMany({
        data: {
          id: input.id,
          restaurant_id: restaurantId,
          owner_store_id: store.storeId,
          name: input.name,
          kind: input.kind,
          sort_order: sortOrder,
        },
        skipDuplicates: true,
      });
      if (count === 0) return;
      await tx.restaurant_menu_sections.createMany({
        data: input.sections.map((name, index) => ({
          menu_id: input.id,
          name,
          sort_order: index,
        })),
      });
      await this.record(tx, store, 'menu.created', input.id);
    });
    return this.summary(store, input.id);
  }

  /** 区分・品・大きさ・動画との結び付けまで、丸ごと写した下書きを作る */
  async copy(
    store: StoreContext,
    menuId: string,
    input: z.output<typeof copyMenuInput>,
  ): Promise<MenuSummary> {
    await this.transaction.run(
      async (tx) => {
        await lockMenus(tx, store.storeId);
        const source = await this.find(tx, store.storeId, menuId);
        const { count } = await tx.restaurant_menus.createMany({
          data: {
            id: input.id,
            restaurant_id: source.restaurant_id,
            owner_store_id: store.storeId,
            name: input.name ?? source.name,
            kind: source.kind,
            description: source.description,
            valid_from: source.valid_from,
            valid_until: source.valid_until,
            translations: source.translations ?? {},
            sort_order: await this.nextOrder(tx, store.storeId),
          },
          skipDuplicates: true,
        });
        if (count === 0) return;
        await copyContents(tx, menuId, input.id);
        await this.record(tx, store, 'menu.created', input.id, {
          copiedFrom: menuId,
        });
      },
      { timeoutMs: 15_000 },
    );
    return this.summary(store, input.id);
  }

  async update(
    store: StoreContext,
    menuId: string,
    { lockNo, ...input }: z.output<typeof updateMenuInput>,
  ): Promise<MenuSummary> {
    await this.transaction.run(async (tx) => {
      await lockMenus(tx, store.storeId);
      const menu = await this.find(tx, store.storeId, menuId);
      if (menu.lock_no !== lockNo) throw conflict('EDITED_BY_OTHERS');
      // 出したまま種類を変えると、同じ種類が 2 つ出てしまう
      if (menu.is_published && input.kind && input.kind !== menu.kind)
        throw conflict('MENU_IS_PUBLISHED');
      const from =
        input.validFrom === undefined ? iso(menu.valid_from) : input.validFrom;
      const until =
        input.validUntil === undefined
          ? iso(menu.valid_until)
          : input.validUntil;
      if (from && until && from > until)
        throw badRequest('VALIDATION_ERROR', 'date_order', {
          issues: [
            { path: 'validUntil', code: 'custom', message: 'date_order' },
          ],
        });
      await tx.restaurant_menus.update({
        where: { id: menuId },
        data: {
          name: input.name,
          kind: input.kind,
          description: input.description,
          valid_from: toDate(input.validFrom),
          valid_until: toDate(input.validUntil),
          translations: isRenamed(menu, input)
            ? withoutStaleDrafts(
                menu.translations as Translations,
                input.translations,
              )
            : input.translations,
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
        select: { id: true },
      });
    });
    return this.summary(store, menuId);
  }

  async setDeleted(
    store: StoreContext,
    menuId: string,
    isDeleted: boolean,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      await lockMenus(tx, store.storeId);
      const menu = await tx.restaurant_menus.findFirst({
        where: { id: menuId, owner_store_id: store.storeId },
        select: { is_published: true },
      });
      if (!menu) throw notFound('NOT_FOUND');
      if (isDeleted && menu.is_published) throw conflict('MENU_IS_PUBLISHED');
      await tx.restaurant_menus.update({
        where: { id: menuId },
        data: {
          deleted_at: isDeleted ? new Date() : null,
          // 消したメニューが、予約の時刻に勝手に出てこないように
          publish_at: null,
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
        select: { id: true },
      });
      await this.record(
        tx,
        store,
        isDeleted ? 'menu.deleted' : 'menu.restored',
        menuId,
      );
    });
  }

  async reorder(store: StoreContext, ids: readonly string[]): Promise<void> {
    await this.transaction.run(async (tx) => {
      await lockMenus(tx, store.storeId);
      await tx.$executeRaw`
        UPDATE restaurant_menus SET sort_order = wanted.position - 1
        FROM unnest(${[...ids]}::uuid[]) WITH ORDINALITY AS wanted(id, position)
        WHERE restaurant_menus.id = wanted.id AND restaurant_menus.owner_store_id = ${store.storeId}::uuid`;
    });
  }

  /** いま公開するか、時刻を決めて公開を予約する */
  async publish(
    store: StoreContext,
    menuId: string,
    publishAtMs: number | null,
  ): Promise<PublishMenuResult> {
    const now = Date.now();
    if (publishAtMs !== null && publishAtMs > now + YEAR_MS)
      throw badRequest('VALIDATION_ERROR', 'publish_too_far', {
        issues: [
          { path: 'publishAtMs', code: 'custom', message: 'publish_too_far' },
        ],
      });
    const serviceDate = await this.reader.serviceDate(store);
    const replaced = await this.transaction.run(async (tx) => {
      await lockMenus(tx, store.storeId);
      const menu = await this.find(tx, store.storeId, menuId);
      if (menu.is_published) return [];
      const shown = await tx.restaurant_menu_items.count({
        where: { menu_id: menuId, deleted_at: null, is_hidden: false },
      });
      if (shown === 0) throw unprocessable('MENU_EMPTY');
      const uncategorized = await tx.restaurant_menu_items.findMany({
        where: { ...UNCATEGORIZED, menu_id: menuId },
        orderBy: { sort_order: 'asc' },
        select: { id: true },
      });
      if (uncategorized.length > 0)
        throw unprocessable('MENU_NEEDS_CATEGORY', undefined, {
          itemIds: uncategorized.map((item) => item.id),
        });
      if (publishAtMs === null || publishAtMs <= now) {
        return this.publisher.publishIn(
          tx,
          {
            ...menu,
            storeId: store.storeId,
            organizationId: store.organizationId,
          },
          serviceDate,
        );
      }
      await tx.restaurant_menus.update({
        where: { id: menuId },
        data: {
          publish_at: new Date(publishAtMs),
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
        select: { id: true },
      });
      await this.record(tx, store, 'menu.scheduled', menuId, { publishAtMs });
      return [];
    });
    return { menu: await this.summary(store, menuId), replaced };
  }

  /** 下げる。公開の予約の取りやめも同じ */
  async unpublish(store: StoreContext, menuId: string): Promise<MenuSummary> {
    await this.transaction.run(async (tx) => {
      await lockMenus(tx, store.storeId);
      const menu = await this.find(tx, store.storeId, menuId);
      if (!menu.is_published && !menu.publish_at) return;
      await tx.restaurant_menus.update({
        where: { id: menuId },
        data: {
          is_published: false,
          publish_at: null,
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
        select: { id: true },
      });
      await this.record(
        tx,
        store,
        menu.is_published ? 'menu.unpublished' : 'menu.schedule_cancelled',
        menuId,
      );
    });
    return this.summary(store, menuId);
  }

  async createSection(
    store: StoreContext,
    menuId: string,
    input: { id: string; name: string },
  ): Promise<MenuSection> {
    return this.transaction.run(async (tx) => {
      await lockMenus(tx, store.storeId);
      await this.find(tx, store.storeId, menuId);
      const { _max } = await tx.restaurant_menu_sections.aggregate({
        where: { menu_id: menuId },
        _max: { sort_order: true },
      });
      await tx.restaurant_menu_sections.createMany({
        data: {
          id: input.id,
          menu_id: menuId,
          name: input.name,
          sort_order: (_max.sort_order ?? -1) + 1,
        },
        skipDuplicates: true,
      });
      await touch(tx, menuId);
      return this.findSection(tx, menuId, input.id);
    });
  }

  async updateSection(
    store: StoreContext,
    menuId: string,
    sectionId: string,
    input: z.output<typeof updateSectionInput>,
  ): Promise<MenuSection> {
    return this.transaction.run(async (tx) => {
      await this.find(tx, store.storeId, menuId);
      const before = await this.findSection(tx, menuId, sectionId);
      const row = await tx.restaurant_menu_sections.update({
        where: { id: sectionId },
        data: {
          name: input.name,
          translations: isRenamed(before, input)
            ? withoutStaleDrafts(before.translations, input.translations)
            : input.translations,
        },
      });
      await touch(tx, menuId);
      return toSection(row);
    });
  }

  /** 区分だけを消す。中の品は消えず、区分なしになる */
  async removeSection(
    store: StoreContext,
    menuId: string,
    sectionId: string,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      await this.find(tx, store.storeId, menuId);
      await this.findSection(tx, menuId, sectionId);
      await tx.restaurant_menu_sections.delete({ where: { id: sectionId } });
      await touch(tx, menuId);
    });
  }

  async layout(
    store: StoreContext,
    menuId: string,
    input: z.output<typeof layoutInput>,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      await lockMenus(tx, store.storeId);
      await this.find(tx, store.storeId, menuId);
      if (input.sectionIds) {
        await tx.$executeRaw`
          UPDATE restaurant_menu_sections SET sort_order = wanted.position - 1
          FROM unnest(${input.sectionIds}::uuid[]) WITH ORDINALITY AS wanted(id, position)
          WHERE restaurant_menu_sections.id = wanted.id AND restaurant_menu_sections.menu_id = ${menuId}::uuid`;
      }
      const groups = input.groups ?? [];
      const sectionIds = groups.flatMap((group) => group.sectionId ?? []);
      const known = await tx.restaurant_menu_sections.count({
        where: { menu_id: menuId, id: { in: sectionIds } },
      });
      // 並べ替えている間に、ほかの人が区分を消した
      if (known !== new Set(sectionIds).size) throw notFound('NOT_FOUND');
      const rows = groups.flatMap((group) =>
        group.itemIds.map((id, index) => ({
          id,
          sectionId: group.sectionId,
          index,
        })),
      );
      await tx.$executeRaw`
        UPDATE restaurant_menu_items SET section_id = wanted.section_id, sort_order = wanted.sort_order
        FROM unnest(${rows.map((row) => row.id)}::uuid[], ${rows.map((row) => row.sectionId)}::uuid[],
          ${rows.map((row) => row.index)}::int[]) AS wanted(id, section_id, sort_order)
        WHERE restaurant_menu_items.id = wanted.id AND restaurant_menu_items.menu_id = ${menuId}::uuid`;
      await touch(tx, menuId);
    });
  }

  async deletedItems(
    store: StoreContext,
    menuId: string,
  ): Promise<DeletedItem[]> {
    await this.find(this.transaction.db, store.storeId, menuId);
    return this.reader.deletedItems(menuId);
  }

  private async summary(
    store: StoreContext,
    menuId: string,
  ): Promise<MenuSummary> {
    return this.reader.summary(
      this.transaction.db,
      store.storeId,
      await this.reader.serviceDate(store),
      menuId,
    );
  }

  private async findReplaced(storeId: string, menu: MenuSummary) {
    if (menu.status === 'published' || !isOnePerKind(menu.kind)) return null;
    return this.transaction.db.restaurant_menus.findFirst({
      where: { owner_store_id: storeId, kind: menu.kind, is_published: true },
      select: { id: true, name: true },
    });
  }

  async find(tx: Tx, storeId: string, menuId: string) {
    const menu = await tx.restaurant_menus.findFirst({
      where: { id: menuId, owner_store_id: storeId, deleted_at: null },
    });
    if (!menu) throw notFound('NOT_FOUND');
    return { ...menu, kind: menu.kind as MenuKind };
  }

  private async findSection(tx: Tx, menuId: string, sectionId: string) {
    const row = await tx.restaurant_menu_sections.findFirst({
      where: { id: sectionId, menu_id: menuId },
    });
    if (!row) throw notFound('NOT_FOUND');
    return toSection(row);
  }

  private async nextOrder(tx: Tx, storeId: string): Promise<number> {
    const { _count, _max } = await tx.restaurant_menus.aggregate({
      where: { owner_store_id: storeId, deleted_at: null },
      _count: true,
      _max: { sort_order: true },
    });
    if (_count >= MAX_MENUS)
      throw unprocessable('TOO_MANY_ROWS', 'too many menus', {
        max: MAX_MENUS,
      });
    return (_max.sort_order ?? -1) + 1;
  }

  private record = (
    tx: Tx,
    store: StoreContext,
    action: string,
    targetId: string,
    detail?: Record<string, string | number>,
  ) =>
    this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'menu',
      targetId,
      detail,
    });
}

/** 一覧の «最後に直した» は、中の品を直しても進む */
export const touch = (tx: Tx, menuId: string) =>
  tx.restaurant_menus.updateMany({
    where: { id: menuId },
    data: { updated_at: new Date() },
  });

/** 翻訳の元になる日本語が変わるか */
export const isRenamed = (
  before: { name: string; description?: string | null },
  input: { name?: string; description?: string | null },
): boolean =>
  (input.name !== undefined && input.name !== before.name) ||
  (input.description !== undefined &&
    input.description !== (before.description ?? null));

const iso = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;
/** undefined は «直さない»、null は «空にする» */
const toDate = (date: string | null | undefined) =>
  date ? new Date(date) : date;

async function copyContents(tx: Tx, from: string, to: string): Promise<void> {
  const [sections, items] = await Promise.all([
    tx.restaurant_menu_sections.findMany({ where: { menu_id: from } }),
    tx.restaurant_menu_items.findMany({
      where: { menu_id: from, deleted_at: null },
      include: {
        restaurant_menu_item_options: true,
        restaurant_menu_item_media: true,
      },
    }),
  ]);
  const newId = new Map(
    [...sections, ...items].map((row) => [row.id, randomUUID()]),
  );
  const idOf = (id: string) => newId.get(id) as string;
  const now = new Date();
  await tx.restaurant_menu_sections.createMany({
    data: sections.map((row) => ({
      ...row,
      translations: row.translations ?? {},
      id: idOf(row.id),
      menu_id: to,
      created_at: now,
    })),
  });
  await tx.restaurant_menu_items.createMany({
    data: items.map(
      ({
        restaurant_menu_item_options: _options,
        restaurant_menu_item_media: _media,
        ...row
      }) => ({
        ...row,
        translations: row.translations ?? {},
        id: idOf(row.id),
        menu_id: to,
        section_id: row.section_id && idOf(row.section_id),
        created_at: now,
        updated_at: now,
        lock_no: 0,
      }),
    ),
  });
  await tx.restaurant_menu_item_options.createMany({
    data: items.flatMap((item) =>
      item.restaurant_menu_item_options.map((row) => ({
        ...row,
        translations: row.translations ?? {},
        id: randomUUID(),
        menu_item_id: idOf(item.id),
      })),
    ),
  });
  await tx.restaurant_menu_item_media.createMany({
    data: items.flatMap((item) =>
      item.restaurant_menu_item_media.map((row) => ({
        ...row,
        menu_item_id: idOf(item.id),
      })),
    ),
  });
}
