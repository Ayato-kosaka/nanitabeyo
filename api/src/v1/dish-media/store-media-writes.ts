// api/src/v1/dish-media/store-media-writes.ts
//
// #2377 店舗の写真・動画と、SNS の投稿の行（dish_media）を書き換える処理が、共通で使う部品。
// 鍵の取得、運営による停止の記録と照合、使われなくなった行の扱いは、ここだけに置く。
//
// 【設計】
// - 鍵は、必ず «店舗の鍵（lockStoreMedia）→ 投稿の鍵（lockPosts）→ 行» の順に取る。順序が違うと、店舗の操作・利用者の
//   取り込み・料理の種類の整理（scripts/…/9_5_remap_dish_categories_to_searchable.py）が互いに待ち合って停止する。
// - 店舗が解約済みでないこと・店舗マスターの運営者であることの確認は、business/stores/store-lock.ts にある。
// - 参照するのは一般向けのスキーマの表だけ。店舗向けのスキーマが無い DB でも動作する。

import { Prisma } from '../../../../shared/prisma/client';

type Tx = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>;

/** SNS の投稿 1 件。サービスと投稿の ID で特定する */
export type PostKey = { provider: string; externalContentId: string };

/** 同じ店舗の写真・動画・投稿への変更を、1 件ずつ順に行う。料理の種類の整理の処理も、同じ名前の鍵を取る */
export const lockStoreMedia = (tx: Tx, storeId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`menu-media:${storeId}`}, 0))`;

/**
 * SNS の投稿の鍵。1 つの処理で必要なものを、最初にまとめて渡す。
 * 投稿の ID の順に取るため、1 件ずつ取る処理との間でも、互いに待ち合わない
 */
export async function lockPosts(
  tx: Tx,
  restaurantId: string,
  externalContentIds: readonly string[],
): Promise<void> {
  const keys = [...new Set(externalContentIds)]
    .sort()
    .map((id) => `sns-post:${restaurantId}:${id}`);
  if (keys.length === 0) return;
  await tx.$executeRaw`
    SELECT pg_advisory_xact_lock(hashtextextended(ordered.key, 0))
    FROM (SELECT key FROM unnest(${keys}::text[]) WITH ORDINALITY AS wanted(key, position) ORDER BY position) ordered`;
}

// ---- 運営による停止 ----

/**
 * 運営が掲載を停止した店舗のファイルか。
 * 行の ID ではなくファイルで判定する。ID で判定すると、送信済みのファイルの再送や、別の料理に登録した複製から再び掲載できる
 */
export async function isStoppedFile(
  tx: Tx,
  storeId: string,
  mediaPath: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM restaurant_media_stops
    WHERE owner_store_id = ${storeId}::uuid AND media_path = ${mediaPath}`;
  return rows.length > 0;
}

/** 運営が掲載を停止した SNS の投稿か。その店舗マスターの、すべての料理での登録を止める */
export async function isStoppedPost(
  tx: Tx,
  restaurantId: string,
  { provider, externalContentId }: PostKey,
): Promise<boolean> {
  const [{ is_stopped }] = await tx.$queryRaw<{ is_stopped: boolean }[]>`
    SELECT ${isStoppedPostSql(
      Prisma.sql`${restaurantId}::uuid`,
      Prisma.sql`${provider}`,
      Prisma.sql`${externalContentId}`,
    )} AS is_stopped`;
  return is_stopped;
}
const isStoppedPostSql = (
  restaurantId: Prisma.Sql,
  provider: Prisma.Sql,
  externalContentId: Prisma.Sql,
) => Prisma.sql`EXISTS (SELECT 1 FROM restaurant_media_stops stop
      WHERE stop.restaurant_id = ${restaurantId} AND stop.provider = ${provider}
        AND stop.external_content_id = ${externalContentId})`;

type Stopped = {
  /** 登録した店舗。利用者だけが登録した投稿は null */
  storeId: string | null;
};
/**
 * 運営による掲載の停止。すでに掲載していなければ null を返す。
 *
 * 【設計】
 * - 同じ写真・投稿を別の料理にも登録していると、行は料理の種類ごとに分かれる。1 行だけを停止すると残りが
 *   表示され続けるため、店舗の写真は同じ店舗の同じファイル、SNS の投稿は同じ店舗マスターの同じ投稿の行をすべて停止する。
 * - 停止は専用の表に記録し、料理との対応は外す。対応を記録に使うと、料理を削除したときに記録が失われ、
 *   動画 1 品 1 本の枠も空かないため。
 */
export async function stopStoreMedia(
  tx: Tx,
  id: string,
  by: { personId?: string; reason?: string },
): Promise<Stopped | null> {
  const [personId, reason] = [by.personId ?? null, by.reason ?? null];
  const [media] = await tx.$queryRaw<
    {
      owner_store_id: string | null;
      added_by_store_id: string | null;
      media_path: string | null;
      restaurant_id: string;
      provider: string | null;
      external_content_id: string | null;
    }[]
  >`
    SELECT dm.owner_store_id, dm.added_by_store_id, dm.media_path, d.restaurant_id,
      dmee.provider, dmee.external_content_id
    FROM dish_media dm JOIN dishes d ON d.id = dm.dish_id
    LEFT JOIN dish_media_external_embeddings dmee ON dmee.dish_media_id = dm.id
    WHERE dm.id = ${id}::uuid AND dm.deleted_at IS NULL`;
  if (!media) return null;
  let same: Prisma.Sql;
  if (media.owner_store_id) {
    await lockStoreMedia(tx, media.owner_store_id);
    await tx.$executeRaw`
      INSERT INTO restaurant_media_stops (restaurant_id, owner_store_id, media_path, reason, stopped_by)
      VALUES (${media.restaurant_id}::uuid, ${media.owner_store_id}::uuid, ${media.media_path},
        ${reason}, ${personId}::uuid) ON CONFLICT DO NOTHING`;
    same = Prisma.sql`
      SELECT id FROM dish_media
      WHERE owner_store_id = ${media.owner_store_id}::uuid AND media_path = ${media.media_path}`;
  } else if (media.provider && media.external_content_id) {
    await lockPosts(tx, media.restaurant_id, [media.external_content_id]);
    await tx.$executeRaw`
      INSERT INTO restaurant_media_stops (restaurant_id, provider, external_content_id, reason, stopped_by)
      VALUES (${media.restaurant_id}::uuid, ${media.provider}, ${media.external_content_id},
        ${reason}, ${personId}::uuid) ON CONFLICT DO NOTHING`;
    same = Prisma.sql`
      SELECT dmee.dish_media_id AS id FROM dish_media_external_embeddings dmee
      JOIN dishes d ON d.id = dmee.dish_id
      WHERE d.restaurant_id = ${media.restaurant_id}::uuid AND dmee.provider = ${media.provider}
        AND dmee.external_content_id = ${media.external_content_id}`;
  } else {
    // 利用者が撮影した写真・動画。登録し直す経路が無いため、行を非表示にするだけでよい
    same = Prisma.sql`SELECT ${id}::uuid AS id`;
  }
  // 停止の時刻と同じ now() を入れる。停止を解除するときに、停止と同時に非表示にした行を見分けるため
  const count = await tx.$executeRaw`
    UPDATE dish_media SET deleted_at = now(), updated_at = now(), lock_no = lock_no + 1
    WHERE id IN (${same}) AND deleted_at IS NULL`;
  await tx.$executeRaw`
    DELETE FROM restaurant_menu_item_media WHERE dish_media_id IN (${same})`;
  return count > 0
    ? { storeId: media.owner_store_id ?? media.added_by_store_id }
    : null;
}

// ---- 使われなくなった行 ----

/**
 * 利用者が使っている投稿か: «食べたい» に保存した利用者（退会した利用者を除く）がいる、または口コミが付いている。
 * `dm` は dish_media
 */
const IS_USED_BY_GUESTS_DM = Prisma.sql`(
  EXISTS (SELECT 1 FROM reactions r JOIN users u ON u.id = r.user_id AND u.deleted_at IS NULL
    WHERE r.target_type = 'dish_media' AND r.target_id = dm.id::text AND r.action_type = 'save')
  OR EXISTS (SELECT 1 FROM dish_reviews dr
    WHERE dr.created_dish_media_id = dm.id AND dr.deleted_at IS NULL))`;

/**
 * どの料理からも外れた店舗の素材を、非表示にする。保存・いいねをした利用者には «削除された投稿» と表示する。
 * 対象は、操作した店舗（storeId）が登録した行だけ。
 *
 * 【設計】
 * - 店舗の写真・動画: 料理との対応（削除した料理を含む。削除を取り消すと写真も戻るため）か、口コミがあれば残す。
 * - 店舗が追加した SNS の投稿: 登録元の店舗の、削除していない料理との対応があれば残す。無くなった場合は、
 *   利用者が使っている投稿だけ、登録元を外して «投稿» として残す（利用者の «食べたい» から消さないため）。
 *   ここで数える対応は、種類が一致する料理（種類が空欄の料理を含む）との対応に限る。
 */
export async function removeUnusedMedia(
  tx: Tx,
  storeId: string,
  dishMediaIds: readonly string[],
): Promise<void> {
  if (dishMediaIds.length === 0) return;
  await tx.$executeRaw`
    WITH unused AS (
      SELECT dm.id, dm.added_by_store_id IS NOT NULL AND ${IS_USED_BY_GUESTS_DM} AS stays_as_post
      FROM dish_media dm
      WHERE dm.id = ANY(${[...dishMediaIds]}::uuid[]) AND dm.deleted_at IS NULL
        AND ${storeId}::uuid IN (dm.owner_store_id, dm.added_by_store_id)
        AND NOT EXISTS (
          SELECT 1 FROM restaurant_menu_item_media link
          JOIN restaurant_menu_items item ON item.id = link.menu_item_id
          WHERE link.dish_media_id = dm.id AND (
            dm.owner_store_id IS NOT NULL
            OR (item.deleted_at IS NULL AND item.owner_store_id = dm.added_by_store_id
              AND (item.dish_id IS NULL OR item.dish_id = dm.dish_id))))
        AND (dm.added_by_store_id IS NOT NULL OR NOT EXISTS (
          SELECT 1 FROM dish_reviews dr WHERE dr.created_dish_media_id = dm.id AND dr.deleted_at IS NULL))
    )
    UPDATE dish_media SET
      deleted_at = CASE WHEN unused.stays_as_post THEN NULL ELSE now() END,
      added_by_store_id = CASE WHEN unused.stays_as_post THEN NULL ELSE dish_media.added_by_store_id END,
      updated_at = now(), lock_no = dish_media.lock_no + 1
    FROM unused WHERE dish_media.id = unused.id`;
}

/**
 * 削除を取り消した料理に付いている、店舗が追加した投稿を表示に戻す。料理の行を変更する前に呼ぶ。
 * 店舗がその料理から外した投稿と、運営が停止した投稿は、対応が消えているため戻らない（停止の記録も照合する）。
 * 種類が料理と一致しない投稿は戻さない（登録していない種類の料理として表示されるため）
 */
export async function restoreAddedPosts(
  tx: Tx,
  storeId: string,
  itemIds: readonly string[],
): Promise<void> {
  if (itemIds.length === 0) return;
  await tx.$executeRaw`
    UPDATE dish_media SET deleted_at = NULL, updated_at = now(), lock_no = dish_media.lock_no + 1
    FROM restaurant_menu_item_media link
    JOIN restaurant_menu_items item ON item.id = link.menu_item_id
    JOIN dish_media_external_embeddings dmee ON dmee.dish_media_id = link.dish_media_id
    WHERE link.menu_item_id = ANY(${[...itemIds]}::uuid[]) AND dish_media.id = link.dish_media_id
      AND (item.dish_id IS NULL OR item.dish_id = dish_media.dish_id)
      AND dish_media.deleted_at IS NOT NULL AND dish_media.added_by_store_id = ${storeId}::uuid
      AND NOT ${isStoppedPostSql(
        Prisma.sql`item.restaurant_id`,
        Prisma.sql`dmee.provider`,
        Prisma.sql`dmee.external_content_id`,
      )}`;
}
