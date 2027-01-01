// api/src/v1/dish-media/store-media.ts
//
// #2247 / #2246 / #2377 店舗が登録した料理（restaurant_menu_items）と、その写真・動画・投稿を、一般向けの経路でどう扱うか。
// «掲載中か»«素材と料理が一致するか»«売り切れか» の SQL の条件は、ここだけに置く。
//
// 【設計】
// - 表示してよいのは «ページを公開している店舗の、公開中で掲載期間内の料理» の素材だけ。
//   掲載の停止は料理の `is_published` を変えないため、`restaurant_profiles` まで確かめる。
// - 素材との対応（restaurant_menu_item_media）は、料理の種類を変えた後も残る場合がある。有効なのは
//   **料理の `dish_id` と素材の `dish_id` が一致する対応だけ**とし、写真・料理名・価格のすべてで同じ条件（IS_ITEM_OF_DM）を使う。
// - 一覧と提案（`usable-dish-media-filter.ts`）は、これに加えて売り切れも見る。
//   ID で直接開く経路（共有リンク・保存・いいね・投票の候補）は見ない。売り切れの間だけ «削除された» と表示しないため。
// - 売り切れは、昼と夜のどちらかを注文できれば売り切れとしない。昼が売り切れでも、夜の食事として提案するため。
//   時刻では判定しない。
// - 参照するのは一般向けのスキーマの表だけ。店舗向けのスキーマが無い DB でも動作する。

import { Prisma, type PrismaClient } from '../../../../shared/prisma/client';

/**
 * 今日の営業日。境目は店舗ごとの設定を読まず、既定の午前 5 時で数える
 * （業務用のスキーマが無い DB でも動かすため）。
 */
const SERVICE_DATE = Prisma.sql`((now() AT TIME ZONE 'Asia/Tokyo') - interval '5 hours')::date`;

/** `rmi` を、店舗ページで提供している時間帯（店舗が全体を止めている時間帯を除く）。`SELECT 1` の後に続ける */
const SERVED_SLOT_OF_RMI = Prisma.sql`
        FROM restaurant_profiles rp
        CROSS JOIN unnest(CASE WHEN rmi.serving_slots = '{}' THEN ARRAY['lunch', 'dinner']
          ELSE rmi.serving_slots END) AS served(slot)
        WHERE rp.restaurant_id = rmi.restaurant_id
          AND rp.owner_store_id = rmi.owner_store_id
          AND rp.is_published
          AND served.slot <> ALL (rp.paused_slots)`;

/**
 * `rmi`（restaurant_menu_items）が掲載中か。画面で同じ判定をする場合は shared/domain/menu.ts の listingOf・servedSlots を使う。
 * 削除した料理は必ず非公開になり、公開中の料理には必ず `dish_id` がある（表の CHECK 制約）ため、どちらも見ない。
 */
export const IS_LISTED_RMI = Prisma.sql`
      rmi.is_published
      AND (rmi.listed_from IS NULL OR rmi.listed_from <= ${SERVICE_DATE})
      AND (rmi.listed_until IS NULL OR rmi.listed_until >= ${SERVICE_DATE})
      AND EXISTS (SELECT 1 ${SERVED_SLOT_OF_RMI})`;

/** 掲載中の `rmi` を、昼と夜のどちらかで注文できるか */
export const IS_ORDERABLE_RMI = Prisma.sql`
      rmi.is_available
      AND EXISTS (SELECT 1 ${SERVED_SLOT_OF_RMI}
          AND COALESCE(CASE served.slot WHEN 'lunch' THEN rmi.lunch_sold_out_on
            ELSE rmi.dinner_sold_out_on END < ${SERVICE_DATE}, true))`;

/**
 * 素材・投稿 `dm` に、掲載中の料理 `rmi` の名前と価格を付けてよいか。写真を表示する条件にも同じものを使う。
 * 店舗の素材には、登録した店舗の料理だけを付ける。
 */
export const IS_ITEM_OF_DM = Prisma.sql`
      rmi.dish_id = dm.dish_id
      AND (dm.owner_store_id IS NULL OR rmi.owner_store_id = dm.owner_store_id)
      AND ${IS_LISTED_RMI}`;

/** 素材・投稿 `dm` に対応する、掲載中の料理。`SELECT 1` の後に続ける */
export const LISTED_MENU_ITEM_OF_DM = Prisma.sql`
    FROM restaurant_menu_item_media rmim
    JOIN restaurant_menu_items rmi ON rmi.id = rmim.menu_item_id
      AND ${IS_ITEM_OF_DM}
    WHERE rmim.dish_media_id = dm.id`;

/**
 * 店舗の素材 `dm` に対応する、公開中の料理。店舗ページの公開・掲載期間・提供する時間帯・売り切れは見ない
 * （解約中の店舗と、一時的に停止している店舗を含める場合に使う）。`SELECT 1` の後に続ける
 */
export const PUBLISHED_MENU_ITEM_OF_DM = Prisma.sql`
    FROM restaurant_menu_item_media rmim
    JOIN restaurant_menu_items rmi ON rmi.id = rmim.menu_item_id
      AND rmi.owner_store_id = dm.owner_store_id AND rmi.dish_id = dm.dish_id AND rmi.is_published
    WHERE rmim.dish_media_id = dm.id`;

/** LISTED_MENU_ITEM_OF_DM のうち、昼と夜のどちらかで注文できる料理 */
export const ORDERABLE_MENU_ITEM_OF_DM = Prisma.sql`${LISTED_MENU_ITEM_OF_DM}
      AND ${IS_ORDERABLE_RMI}`;

/** ID で参照された `dm` を表示してよいか。投稿は常に真で、店舗の素材は掲載中のときだけ真 */
export const IS_LISTED_OR_POST_OF_DM = Prisma.sql`
  (dm.owner_store_id IS NULL OR EXISTS (SELECT 1 ${LISTED_MENU_ITEM_OF_DM}))`;

/**
 * 店舗が追加した SNS の投稿 `dm` を、一覧と提案に出してよいか。ほかの素材は常に真。
 *
 * 【設計】登録元の店舗のページが公開中の間だけ出す。登録元の店舗の、削除していない料理に付いている投稿は、
 * そのいずれかが掲載中の場合に限る（提供を終えた料理の投稿を出さないため）。料理に付いていない投稿は、ページだけで判定する。
 * ID で直接開く経路（保存・共有リンク）では見ない。
 */
export const IS_SHOWN_IF_ADDED_DM = Prisma.sql`
  (dm.added_by_store_id IS NULL OR (
    EXISTS (SELECT 1 FROM dishes added_dish
      JOIN restaurant_profiles rp ON rp.restaurant_id = added_dish.restaurant_id
        AND rp.owner_store_id = dm.added_by_store_id
        AND rp.is_published
      WHERE added_dish.id = dm.dish_id)
    AND COALESCE((SELECT bool_or(${IS_LISTED_RMI})
      FROM restaurant_menu_item_media rmim
      JOIN restaurant_menu_items rmi ON rmi.id = rmim.menu_item_id
        AND rmi.owner_store_id = dm.added_by_store_id
        AND rmi.deleted_at IS NULL
      WHERE rmim.dish_media_id = dm.id), true)))`;

/** 店舗が登録した写真・動画か。利用者の投稿を、店舗が自分の料理に付けたものは含まない */
export const isStoreMedia = (dm = Prisma.sql`dm`) =>
  Prisma.sql`${dm}.owner_store_id IS NOT NULL`;

/**
 * 同じ料理に複数のメディアがあるときの優先順（小さいほうが先）。
 * 利用者と SNS の投稿 → 店舗の写真・動画 → 外部から取り込んだ写真
 */
export const ORIGIN_RANK_OF_DM = Prisma.sql`
  CASE
    WHEN ${isStoreMedia()} THEN 1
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
 * 公開中の料理に登録した写真の枚数。行の数ではなくファイルの数で数える（同じ写真を複数の料理で使用すると、
 * 行は料理の種類ごとに分かれるため）。動画は数えない。
 * 利用料の割引条件に使う «登録の実績» なので、店舗ページの公開・掲載期間・売り切れは見ない（一時的な停止で条件から外さない）。
 */
export async function countPublishedMenuPhotos(
  db: Pick<PrismaClient, '$queryRaw'>,
  storeId: string,
): Promise<number> {
  const [row] = await db.$queryRaw<{ count: number }[]>`
    SELECT count(DISTINCT dm.media_path)::int AS count
    FROM dish_media dm
    WHERE dm.owner_store_id = ${storeId}::uuid AND dm.deleted_at IS NULL
      AND EXISTS (SELECT 1 ${PUBLISHED_MENU_ITEM_OF_DM} AND rmim.kind = 'photo')`;
  return row.count;
}
