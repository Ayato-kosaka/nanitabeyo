// api/src/v1/dish-media/store-photos.ts
//
// #2247 店舗が品目に付けた写真（`dish_media.owner_store_id` あり）を、一般向けの経路でどう扱うか。
//
// 【設計】
// - 出してよいのは «掲載を認められた店舗の、公開中のメニューにある、非表示・削除でない品目» の写真だけ。
//   掲載の取り消しはメニューの `is_published` を変えないため、`restaurant_profiles` まで確かめる。
// - 一覧と提案（`usable-dish-media-filter.ts`）は、これに加えて «いま提供しているか»（品切れ・掲載期間）も見る。
//   ID で直接開く経路（共有リンク・保存・いいね・投票の候補）は見ない。品切れの間だけ «削除された» と出さないため。
// - 参照するのは一般向けのスキーマの表だけ。業務用のスキーマが無い DB でも動く。

import { Prisma, type PrismaClient } from '../../../../shared/prisma/client';

/** `dm` の写真が付いている、掲載中の品目。`SELECT 1` の後に続ける */
export const LISTED_MENU_ITEM_OF_DM = Prisma.sql`
    FROM restaurant_menu_item_media rmim
    JOIN restaurant_menu_items rmi ON rmi.id = rmim.menu_item_id
      AND rmi.deleted_at IS NULL
      AND NOT rmi.is_hidden
    JOIN restaurant_menus rm ON rm.id = rmi.menu_id
      AND rm.owner_store_id = dm.owner_store_id
      AND rm.is_published
      AND rm.deleted_at IS NULL
    JOIN restaurant_profiles rp ON rp.restaurant_id = rm.restaurant_id
      AND rp.owner_store_id = rm.owner_store_id
      AND rp.is_published
    WHERE rmim.dish_media_id = dm.id`;

/**
 * 同じ料理に複数のメディアがあるときの優先順（小さいほうが先）。
 * 利用者と SNS の投稿 → 店舗の写真 → 外部から取り込んだ写真
 */
export const ORIGIN_RANK_OF_DM = Prisma.sql`
  CASE
    WHEN dm.owner_store_id IS NOT NULL THEN 1
    WHEN dm.user_id IS NULL AND dm.render_type = 'stored' THEN 2
    ELSE 0
  END`;

/** 渡した行のうち、掲載中でない店舗写真の ID。店舗写真が無ければ問い合わせない */
export async function findUnlistedStorePhotoIds(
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

/** お客様に表示している品目の写真の枚数。同じ写真を複数の品目で使っていても 1 枚と数える */
export async function countListedMenuPhotos(
  db: Pick<PrismaClient, 'dish_media'>,
  storeId: string,
): Promise<number> {
  return db.dish_media.count({
    where: {
      owner_store_id: storeId,
      deleted_at: null,
      restaurant_menu_item_media: {
        some: {
          restaurant_menu_items: {
            deleted_at: null,
            is_hidden: false,
            restaurant_menus: { is_published: true, deleted_at: null },
          },
        },
      },
    },
  });
}
