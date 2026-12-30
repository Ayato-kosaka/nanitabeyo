// api/src/v1/dish-media/store-media.ts
//
// #2247 / #2246 店舗が料理に登録した写真・動画（`dish_media.owner_store_id` あり）を、一般向けの経路でどう扱うか。
// 料理が «掲載中» かの SQL の条件は、ここだけに置く。
//
// 【設計】
// - 表示してよいのは «ページを公開している店舗の、公開中で掲載期間内の、料理の種類を設定した料理» の素材だけ。
//   掲載の停止は料理の `is_published` を変えないため、`restaurant_profiles` まで確かめる。
// - 一覧と提案（`usable-dish-media-filter.ts`）は、これに加えて売り切れも見る。
//   ID で直接開く経路（共有リンク・保存・いいね・投票の候補）は見ない。売り切れの間だけ «削除された» と表示しないため。
// - 参照するのは一般向けのスキーマの表だけ。店舗向けのスキーマが無い DB でも動作する。

import { Prisma, type PrismaClient } from '../../../../shared/prisma/client';

/**
 * 今日の営業日。境目は店舗ごとの設定を読まず、既定の午前 5 時で数える
 * （業務用のスキーマが無い DB でも動かすため）。
 */
export const SERVICE_DATE = Prisma.sql`((now() AT TIME ZONE 'Asia/Tokyo') - interval '5 hours')::date`;

/**
 * `rmi`（restaurant_menu_items）が掲載中か。画面で同じ判定をする場合は shared/domain/menu.ts の listingOf を使う。
 * 削除した料理は必ず非公開になる（表の CHECK 制約）ため、`deleted_at` は見ない。
 */
export const IS_LISTED_RMI = Prisma.sql`
      rmi.is_published
      AND rmi.dish_category_id IS NOT NULL
      AND (rmi.listed_from IS NULL OR rmi.listed_from <= ${SERVICE_DATE})
      AND (rmi.listed_until IS NULL OR rmi.listed_until >= ${SERVICE_DATE})
      AND EXISTS (SELECT 1 FROM restaurant_profiles rp
        WHERE rp.restaurant_id = rmi.restaurant_id
          AND rp.owner_store_id = rmi.owner_store_id
          AND rp.is_published)`;

/** 店舗の素材 `dm` を登録した、掲載中の料理。`SELECT 1` の後に続ける */
export const LISTED_MENU_ITEM_OF_DM = Prisma.sql`
    FROM restaurant_menu_item_media rmim
    JOIN restaurant_menu_items rmi ON rmi.id = rmim.menu_item_id
      AND rmi.owner_store_id = dm.owner_store_id
      AND ${IS_LISTED_RMI}
    WHERE rmim.dish_media_id = dm.id`;

/** ID で参照された `dm` を表示してよいか。利用者の投稿は常に真で、店舗の素材は掲載中のときだけ真 */
export const IS_LISTED_OR_POST_OF_DM = Prisma.sql`
  (dm.owner_store_id IS NULL OR EXISTS (SELECT 1 ${LISTED_MENU_ITEM_OF_DM}))`;

/**
 * 同じ料理に複数のメディアがあるときの優先順（小さいほうが先）。
 * 利用者と SNS の投稿 → 店舗の写真・動画 → 外部から取り込んだ写真
 */
export const ORIGIN_RANK_OF_DM = Prisma.sql`
  CASE
    WHEN dm.owner_store_id IS NOT NULL THEN 1
    WHEN dm.user_id IS NULL AND dm.render_type = 'stored' THEN 2
    ELSE 0
  END`;

/**
 * 店舗がメニューの画面で決めた写真・動画の順番（小さいほうが先）。店舗の素材でなければ 0。
 * 複数の料理に登録した素材は、掲載中の料理での最も小さい順番を使う。
 *
 * 【設計】店舗提案・店舗詳細・店舗の代表画像は、評価が同じ写真をこの順番で並べる。3 つの経路で
 * 別の順番を使うと、店舗が «先頭» に設定した写真が画面によって変わる。
 */
export const STORE_ORDER_OF_DM = Prisma.sql`
  CASE
    WHEN dm.owner_store_id IS NULL THEN 0
    ELSE COALESCE((SELECT MIN(rmim.sort_order) ${LISTED_MENU_ITEM_OF_DM}), 0)
  END`;

/** 渡した行のうち、掲載中でない店舗の素材の ID。店舗の素材が無ければ問い合わせない */
export async function findUnlistedStoreMediaIds(
  db: Pick<PrismaClient, '$queryRaw'>,
  rows: readonly { id: string; owner_store_id: string | null }[],
): Promise<Set<string>> {
  const ids = rows.filter((row) => row.owner_store_id).map((row) => row.id);
  if (ids.length === 0) return new Set();
  const unlisted = await db.$queryRaw<{ id: string }[]>`
    SELECT dm.id FROM dish_media dm
    WHERE dm.id = ANY(${ids}::uuid[])
      AND NOT EXISTS (SELECT 1 ${LISTED_MENU_ITEM_OF_DM})`;
  return new Set(unlisted.map((row) => row.id));
}

/**
 * 公開中の料理に登録した写真の枚数。同じ写真を複数の料理で使用していても 1 枚と数え、動画は数えない。
 * 利用料の割引条件に使う «登録の実績» なので、店舗ページの公開・掲載期間・売り切れは見ない（一時的な停止で条件から外さない）。
 */
export async function countPublishedMenuPhotos(
  db: Pick<PrismaClient, 'dish_media'>,
  storeId: string,
): Promise<number> {
  return db.dish_media.count({
    where: {
      owner_store_id: storeId,
      deleted_at: null,
      restaurant_menu_item_media: {
        some: {
          kind: 'photo',
          restaurant_menu_items: { is_published: true },
        },
      },
    },
  });
}
