import { Injectable } from '@nestjs/common';
import type {
  CategorySuggestion,
  DishCategoryChoice,
} from '@shared/contracts/menus';
import { BusinessTransaction } from '../../../core/business';
import { DishCategoryVariantsService } from '../../dish-category-variants/dish-category-variants.service';
import { toCategoryChoice } from './menu-reader';

/**
 * #2246 料理の種類の選択肢。
 *
 * 【設計】推定した種類は候補として返すだけで、保存しない。料理の種類は、投稿との関連付けと店舗提案での検索に
 * 使うため、店舗が確認していない値で公開しない。
 */
@Injectable()
export class DishCategoryChoicesService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly variants: DishCategoryVariantsService,
  ) {}

  /** 一般向けの投稿画面と同じ検索。同じ語句で、同じ候補を同じ順に返す */
  async search(q: string): Promise<DishCategoryChoice[]> {
    const found = await this.variants.findDishCategoryVariants({
      q,
      lang: 'ja',
    });
    return found.map(({ dishCategoryId, label }) => ({
      id: dishCategoryId,
      name: label,
    }));
  }

  /**
   * 料理名から推定した候補。
   *
   * 【設計】名前の末尾に一致したものを選ぶ（«鶏の唐揚げ» は唐揚げ）。途中だけに一致する短い語は
   * 候補にしない（«チーズケーキ» をチーズにしない）。
   */
  async suggest(names: readonly string[]): Promise<CategorySuggestion[]> {
    const rows = await this.transaction.db.$queryRaw<
      { name: string; id: string; labels: Record<string, string>; en: string }[]
    >`
      SELECT guess.name, category.id, category.labels, category.label_en AS en
      FROM (
        SELECT DISTINCT ON (wanted.name) wanted.name, variant.dish_category_id AS id
        FROM unnest(${[...new Set(names)]}::text[]) AS wanted(name)
        JOIN dish_category_variants variant ON char_length(variant.surface_form) >= 2
          AND (right(lower(wanted.name), char_length(variant.surface_form)) = variant.surface_form
            OR (char_length(variant.surface_form) >= 4 AND strpos(lower(wanted.name), variant.surface_form) > 0))
        ORDER BY wanted.name,
          (right(lower(wanted.name), char_length(variant.surface_form)) = variant.surface_form) DESC,
          char_length(variant.surface_form) DESC, variant.dish_category_id
      ) guess JOIN dish_categories category ON category.id = guess.id`;
    return rows.map(({ name, id, labels, en }) => ({
      name,
      category: toCategoryChoice({ id, labels, label_en: en }),
    }));
  }
}
