import { Injectable } from '@nestjs/common';
import {
  type createSectionInput,
  MAX_MENU_SECTIONS,
  type updateSectionInput,
} from '@shared/contracts/menus';
import { type MenuSection, withoutStaleDrafts } from '@shared/domain/menu';
import type { z } from 'zod';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { linkedRestaurant } from '../media/photos.service';
import { isRenamed, lockMenu } from './menu-lock';
import { toSection } from './menu-reader';

/** #2197 / #2246 見出し。同じ名前の見出しは、DB の一意制約により登録できない（SECTION_NAME_TAKEN） */
@Injectable()
export class MenuSectionsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  async create(
    store: StoreContext,
    input: z.output<typeof createSectionInput>,
  ): Promise<MenuSection> {
    const restaurantId = linkedRestaurant(store);
    return this.transaction.run(async (tx) => {
      await lockMenu(tx, store.storeId);
      const { _count, _max } = await tx.restaurant_menu_sections.aggregate({
        where: { owner_store_id: store.storeId, id: { not: input.id } },
        _count: true,
        _max: { sort_order: true },
      });
      if (_count >= MAX_MENU_SECTIONS)
        throw unprocessable('TOO_MANY_ROWS', 'too many sections', {
          max: MAX_MENU_SECTIONS,
        });
      const [created] = await tx.restaurant_menu_sections.createManyAndReturn({
        data: [
          {
            id: input.id,
            restaurant_id: restaurantId,
            owner_store_id: store.storeId,
            name: input.name,
            sort_order: (_max.sort_order ?? -1) + 1,
          },
        ],
        skipDuplicates: true,
      });
      if (created) {
        await this.record(tx, store, 'menu_section.created', input.id);
        return toSection(created);
      }
      // 再送の場合は登録済みの見出しを返す。ID が登録されていなければ、名称が重複している
      const known = await tx.restaurant_menu_sections.findUnique({
        where: { id: input.id },
      });
      if (!known) throw conflict('SECTION_NAME_TAKEN');
      // 別の店舗の ID は受け付けない
      if (known.owner_store_id !== store.storeId) throw notFound('NOT_FOUND');
      return toSection(known);
    });
  }

  async update(
    store: StoreContext,
    sectionId: string,
    input: z.output<typeof updateSectionInput>,
  ): Promise<MenuSection> {
    return this.transaction.run(async (tx) => {
      await lockMenu(tx, store.storeId);
      const before = await this.find(tx, store.storeId, sectionId);
      const row = await tx.restaurant_menu_sections.update({
        where: { id: sectionId },
        data: {
          name: input.name,
          translations: isRenamed(before, input)
            ? withoutStaleDrafts(before.translations, input.translations)
            : input.translations,
          updated_at: new Date(),
        },
      });
      await this.record(tx, store, 'menu_section.changed', sectionId);
      return toSection(row);
    });
  }

  /** 見出しだけを削除する。中の料理は残り、見出しなしになる */
  async remove(store: StoreContext, sectionId: string): Promise<void> {
    await this.transaction.run(async (tx) => {
      await lockMenu(tx, store.storeId);
      await this.find(tx, store.storeId, sectionId);
      await tx.restaurant_menu_sections.delete({ where: { id: sectionId } });
      await this.record(tx, store, 'menu_section.deleted', sectionId);
    });
  }

  private async find(
    tx: Tx,
    storeId: string,
    sectionId: string,
  ): Promise<MenuSection> {
    const row = await tx.restaurant_menu_sections.findFirst({
      where: { id: sectionId, owner_store_id: storeId },
    });
    if (!row) throw notFound('NOT_FOUND');
    return toSection(row);
  }

  private record = (
    tx: Tx,
    store: StoreContext,
    action: string,
    targetId: string,
  ) =>
    this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'menu_section',
      targetId,
    });
}
