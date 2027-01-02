import {
  type CourseText,
  type DishDictionary,
  plainWords,
} from '@shared/domain/courseDish';
import { Prisma, type PrismaClient } from '../../../../../shared/prisma/client';
import {
  buildJapaneseLabelVariants,
  DISH_CATEGORY_JA_LABEL_SYNONYMS,
} from '../../dish-media-imports/dish-category-variant-dictionary.service';

type Db = Pick<PrismaClient, '$queryRaw' | 'stores' | 'restaurant_menu_items'>;

/**
 * #2377 コースの文章と料理を照合するための辞書（判定は @shared/domain/courseDish）。
 *
 * 【設計】
 * - 料理の表記は、料理カテゴリーの名前（labels.ja）と、表記の違いの表（dish_category_variants）から取る。
 *   お客様の予約の画面と、店舗のコースの編集画面が、同じ辞書を使う。
 * - 辞書の全件（約 5,000 行）を API へ運ばず、文章に含まれる表記だけを DB で選ぶ。保存（キャッシュ）しないため、
 *   料理カテゴリーの整理の直後も、今の辞書で判定する。
 * - 店舗の名前を含む表記も選ぶ。料理名の一部である店舗の名前（「鳥」）を、文章から除かないため。
 */
export async function readDishDictionary(
  db: Db,
  storeId: string,
  courses: readonly CourseText[],
): Promise<DishDictionary> {
  const text = plainWords(
    courses
      .map(({ name, description }) => `${name}\n${description ?? ''}`)
      .join('\n'),
  );
  if (text === '') return { terms: [], items: [], storeName: '' };
  const store = await db.stores.findUniqueOrThrow({
    where: { id: storeId },
    select: { display_name: true, restaurants: { select: { name: true } } },
  });
  const storeName = store.display_name ?? store.restaurants?.name ?? '';
  const plainName = plainWords(storeName).replace(/ /g, '');
  const isNeeded = (surface: Prisma.Sql) => {
    const plain = Prisma.sql`lower(normalize(${surface}, NFKC))`;
    return Prisma.sql`(strpos(${text}::text, ${plain}) > 0
      OR (${plainName}::text <> '' AND strpos(replace(${plain}, ' ', ''), ${plainName}::text) > 0))`;
  };
  const [categories, items] = await Promise.all([
    db.$queryRaw<
      { id: string; tags: string[]; labels: unknown; surfaces: string[] }[]
    >`
      WITH variant AS (
        SELECT dcv.dish_category_id AS id, array_agg(dcv.surface_form ORDER BY dcv.surface_form) AS surfaces
        FROM dish_category_variants dcv WHERE ${isNeeded(Prisma.sql`dcv.surface_form`)}
        GROUP BY dcv.dish_category_id
      )
      SELECT dc.id, dc.tags, dc.labels, coalesce(variant.surfaces, '{}') AS surfaces
      FROM dish_categories dc LEFT JOIN variant ON variant.id = dc.id
      WHERE variant.id IS NOT NULL OR ${isNeeded(Prisma.sql`(dc.labels ->> 'ja')`)}
        OR dc.labels ->> 'ja' = ANY(${Object.keys(DISH_CATEGORY_JA_LABEL_SYNONYMS)}::text[])
      ORDER BY dc.id`,
    db.restaurant_menu_items.findMany({
      where: {
        owner_store_id: storeId,
        is_published: true,
        deleted_at: null,
        dish_id: { not: null },
      },
      select: {
        name: true,
        dishes: {
          select: {
            category_id: true,
            dish_categories: { select: { tags: true } },
          },
        },
      },
    }),
  ]);
  const parentsOf = new Map(categories.map((row) => [row.id, row.tags]));
  return {
    storeName,
    terms: [
      ...categories.flatMap((row) =>
        row.surfaces.map((surface) => ({ categoryId: row.id, surface })),
      ),
      ...buildJapaneseLabelVariants(categories).map((entry) => ({
        categoryId: entry.dishCategoryId,
        surface: entry.surfaceForm,
      })),
    ].map((term) => ({
      ...term,
      parentIds: parentsOf.get(term.categoryId) ?? [],
    })),
    items: items.flatMap(({ name, dishes: dish }) =>
      dish && text.includes(plainWords(name))
        ? [
            {
              name,
              categoryId: dish.category_id,
              parentIds: dish.dish_categories.tags,
            },
          ]
        : [],
    ),
  };
}
