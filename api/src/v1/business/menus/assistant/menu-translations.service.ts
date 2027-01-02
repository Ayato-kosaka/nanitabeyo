import { Injectable } from '@nestjs/common';
import {
  type DraftTranslation,
  type draftTranslationInput,
  MAX_TRANSLATIONS_PER_DAY,
  TRANSLATIONS_PER_REQUEST,
  type TranslateMenuResult,
} from '@shared/contracts/menuReading';
import {
  fillDrafts,
  languagesToDraft,
  type MenuLanguage,
  type Translations,
} from '@shared/domain/menu';
import type { z } from 'zod';
import {
  BusinessTransaction,
  type StoreContext,
  type Tx,
} from '../../../../core/business';
import { lockMenu } from '../menu-lock';
import { AssistantQuota } from './assistant-quota';
import { MenuAssistant } from './menu-assistant';

type Row = {
  kind: 'section' | 'item';
  id: string;
  name: string;
  description: string | null;
  translations: Translations;
};

/** #2197 自動翻訳。店舗が入力した言語は、読むときと書くときの 2 回確かめて、変えない */
@Injectable()
export class MenuTranslationsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly assistant: MenuAssistant,
    private readonly quota: AssistantQuota,
  ) {}

  async draft(
    store: StoreContext,
    input: z.output<typeof draftTranslationInput>,
  ): Promise<DraftTranslation> {
    await this.quota.take(
      store,
      'menu_item.translated',
      MAX_TRANSLATIONS_PER_DAY,
    );
    const source = {
      name: input.name,
      description: input.description || null,
    };
    const [drafts] = await this.assistant.translate([source], input.languages);
    return {
      translations: fillDrafts({ ...source, translations: {} }, drafts),
      isSample: this.assistant.isSample,
    };
  }

  async translateMenu(
    store: StoreContext,
    languages: readonly MenuLanguage[],
  ): Promise<TranslateMenuResult> {
    const { isSample } = this.assistant;
    const waiting = (
      await this.rows(this.transaction.db, store.storeId)
    ).filter((row) => languagesToDraft(row, languages).length > 0);
    if (waiting.length === 0) return { translated: 0, remaining: 0, isSample };
    const batch = waiting.slice(0, TRANSLATIONS_PER_REQUEST);
    const needed = languages.filter((language) =>
      batch.some((row) => languagesToDraft(row, [language]).length > 0),
    );
    await this.quota.take(
      store,
      'menu_item.translated',
      MAX_TRANSLATIONS_PER_DAY,
    );
    const drafts = await this.assistant.translate(
      batch.map(({ name, description }) => ({ name, description })),
      needed,
    );
    const translated = await this.transaction.run(async (tx) => {
      await lockMenu(tx, store.storeId);
      const current = new Map(
        (await this.rows(tx, store.storeId, true)).map((row) => [row.id, row]),
      );
      let count = 0;
      for (const [index, sent] of batch.entries()) {
        const row = current.get(sent.id);
        // 訳している間に、名前が変わったか削除された
        if (
          !row ||
          row.name !== sent.name ||
          row.description !== sent.description
        )
          continue;
        const filled = fillDrafts(row, drafts[index] ?? {});
        if (JSON.stringify(filled) === JSON.stringify(row.translations))
          continue;
        await this.write(tx, row, filled);
        count += 1;
      }
      return count;
    });
    return { translated, remaining: waiting.length - translated, isSample };
  }

  private async rows(
    tx: Tx,
    storeId: string,
    isLocked = false,
  ): Promise<Row[]> {
    if (isLocked)
      await tx.$queryRaw`SELECT id FROM restaurant_menu_items WHERE owner_store_id = ${storeId}::uuid ORDER BY id FOR UPDATE`;
    return tx.$queryRaw<Row[]>`
      SELECT * FROM (
        SELECT 'section' AS kind, id, name, NULL AS description, translations, 0 AS place, sort_order
        FROM restaurant_menu_sections WHERE owner_store_id = ${storeId}::uuid
        UNION ALL
        SELECT 'item', id, name, description, translations, 1, sort_order
        FROM restaurant_menu_items WHERE owner_store_id = ${storeId}::uuid AND deleted_at IS NULL
      ) source ORDER BY place, sort_order, id`;
  }

  /** 料理の版は進めない。編集中の担当者の保存を、自動翻訳によって断らないため */
  private async write(tx: Tx, { kind, id }: Row, translations: Translations) {
    const change = {
      where: { id },
      data: { translations, updated_at: new Date() },
      select: { id: true },
    };
    if (kind === 'section') await tx.restaurant_menu_sections.update(change);
    else await tx.restaurant_menu_items.update(change);
  }
}
