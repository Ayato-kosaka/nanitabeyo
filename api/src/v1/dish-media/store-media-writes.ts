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
 * 投稿の ID の順に取るため、1 件ずつ取る処理との間でも、互いに待ち合わない。
 * `$executeRaw` で実行する。`$queryRaw` は、鍵の関数の戻り値（void）を復元できず、必ず失敗する（#1629）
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
 * 渡したファイルのうち、運営が掲載を停止したもの。動画を登録する前に、動画と表紙の両方を渡す。
 * 行の ID ではなくファイルで判定する。ID で判定すると、送信済みのファイルの再送や、別の料理に登録した複製から再び掲載できる
 */
export async function findStoppedFiles(
  tx: Tx,
  storeId: string,
  paths: readonly string[],
): Promise<ReadonlySet<string>> {
  const rows = await tx.$queryRaw<{ media_path: string }[]>`
    SELECT media_path FROM restaurant_media_stops
    WHERE owner_store_id = ${storeId}::uuid AND media_path = ANY(${[...paths]}::text[])`;
  return new Set(rows.map((row) => row.media_path));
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
/** 運営が掲載を停止した SNS の投稿か（SQL の条件） */
export const isStoppedPostSql = (
  restaurantId: Prisma.Sql,
  provider: Prisma.Sql,
  externalContentId: Prisma.Sql,
) => Prisma.sql`EXISTS (SELECT 1 FROM restaurant_media_stops stop
      WHERE stop.restaurant_id = ${restaurantId} AND stop.provider = ${provider}
        AND stop.external_content_id = ${externalContentId})`;

/** 渡した投稿のうち、運営が掲載を停止したもの */
export async function findStoppedPosts(
  tx: Tx,
  restaurantId: string,
  posts: readonly PostKey[],
): Promise<PostKey[]> {
  if (posts.length === 0) return [];
  const rows = await tx.$queryRaw<
    { provider: string; external_content_id: string }[]
  >`
    SELECT post.provider, post.external_content_id
    FROM unnest(${posts.map((post) => post.provider)}::text[], ${posts.map((post) => post.externalContentId)}::text[])
      AS post(provider, external_content_id)
    WHERE ${isStoppedPostSql(
      Prisma.sql`${restaurantId}::uuid`,
      Prisma.sql`post.provider`,
      Prisma.sql`post.external_content_id`,
    )}`;
  return rows.map((row) => ({
    provider: row.provider,
    externalContentId: row.external_content_id,
  }));
}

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
 * - 動画を停止すると、動画と表紙の両方のファイルを記録する。写真と動画の表紙は同じ保存先にあり、互いに使い回せるため、
 *   停止したファイルを使う行は、写真・動画・表紙のどれとして使っていても、すべて停止する。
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
    const files = await tx.$queryRaw<{ path: string }[]>`
      SELECT DISTINCT unnest(ARRAY[media_path, thumbnail_path]) AS path FROM dish_media
      WHERE owner_store_id = ${media.owner_store_id}::uuid AND media_path = ${media.media_path}
        AND deleted_at IS NULL`;
    const paths = files.map((file) => file.path);
    await tx.$executeRaw`
      INSERT INTO restaurant_media_stops (restaurant_id, owner_store_id, media_path, reason, stopped_by)
      SELECT ${media.restaurant_id}::uuid, ${media.owner_store_id}::uuid, path, ${reason}, ${personId}::uuid
      FROM unnest(${paths}::text[]) AS file(path) ON CONFLICT DO NOTHING`;
    same = Prisma.sql`
      SELECT id FROM dish_media WHERE owner_store_id = ${media.owner_store_id}::uuid
        AND (media_path = ANY(${paths}::text[]) OR thumbnail_path = ANY(${paths}::text[]))`;
  } else if (media.provider && media.external_content_id) {
    await lockPosts(tx, media.restaurant_id, [media.external_content_id]);
    const post = {
      provider: media.provider,
      externalContentId: media.external_content_id,
    };
    return (await stopPost(tx, media.restaurant_id, post, by))
      ? { storeId: media.added_by_store_id }
      : null;
  } else {
    // 利用者が撮影した写真・動画。登録し直す経路が無いため、行を非表示にするだけでよい
    same = Prisma.sql`SELECT ${id}::uuid AS id`;
  }
  return (await hideStopped(tx, same)) > 0
    ? { storeId: media.owner_store_id ?? media.added_by_store_id }
    : null;
}

/**
 * SNS の投稿の、運営による掲載の停止。その店舗マスターの、同じ投稿の行をすべて停止する。投稿の鍵を取った後に呼ぶ。
 * 表示していない投稿（解約中の店舗の下書き）も停止できる。記録があるため、再開しても登録しない。既に停止していれば false を返す
 */
export async function stopPost(
  tx: Tx,
  restaurantId: string,
  { provider, externalContentId }: PostKey,
  by: { personId?: string; reason?: string },
): Promise<boolean> {
  const recorded = await tx.$executeRaw`
    INSERT INTO restaurant_media_stops (restaurant_id, provider, external_content_id, reason, stopped_by)
    VALUES (${restaurantId}::uuid, ${provider}, ${externalContentId},
      ${by.reason ?? null}, ${by.personId ?? null}::uuid) ON CONFLICT DO NOTHING`;
  const hidden = await hideStopped(
    tx,
    Prisma.sql`
      SELECT dmee.dish_media_id AS id FROM dish_media_external_embeddings dmee
      JOIN dishes d ON d.id = dmee.dish_id
      WHERE d.restaurant_id = ${restaurantId}::uuid AND dmee.provider = ${provider}
        AND dmee.external_content_id = ${externalContentId}`,
  );
  return recorded + hidden > 0;
}

/** 停止した行を非表示にし、料理との対応を外す。非表示にした行の数を返す */
async function hideStopped(tx: Tx, same: Prisma.Sql): Promise<number> {
  // 停止の時刻と同じ now() を入れる。停止を解除するときに、停止と同時に非表示にした行を見分けるため
  const count = await tx.$executeRaw`
    UPDATE dish_media SET deleted_at = now(), updated_at = now(), lock_no = lock_no + 1
    WHERE id IN (${same}) AND deleted_at IS NULL`;
  await tx.$executeRaw`
    DELETE FROM restaurant_menu_item_media WHERE dish_media_id IN (${same})`;
  return count;
}

/**
 * 動画と同時に停止した、表紙の記録か。運営の一覧では、動画の 1 件にまとめて示す。`stop` は restaurant_media_stops
 */
export const IS_COVER_OF_STOPPED_VIDEO = Prisma.sql`EXISTS (
  SELECT 1 FROM restaurant_media_stops video
  JOIN dish_media dm ON dm.owner_store_id = video.owner_store_id AND dm.media_path = video.media_path
  WHERE video.owner_store_id = stop.owner_store_id AND video.stopped_at = stop.stopped_at
    AND video.id <> stop.id AND dm.thumbnail_path = stop.media_path)`;

/** 停止した対象。SNS の投稿の場合だけ、投稿の ID がある */
export type MediaStop = {
  id: string;
  restaurantId: string;
  ownerStoreId: string | null;
  externalContentId: string | null;
};
export async function findMediaStop(
  tx: Tx,
  stopId: string,
): Promise<MediaStop | null> {
  const [stop] = await tx.$queryRaw<MediaStop[]>`
    SELECT id, restaurant_id AS "restaurantId", owner_store_id AS "ownerStoreId",
      external_content_id AS "externalContentId"
    FROM restaurant_media_stops WHERE id = ${stopId}::uuid`;
  return stop ?? null;
}

/**
 * 運営による停止の解除。1 回の停止で作った記録（動画と表紙）をまとめて消す。
 * SNS の投稿は、停止と同時に非表示にした行を表示に戻す。店舗の写真・動画は、店舗が
 * 料理に登録し直す（停止したときに、料理との対応を外しているため）。
 * 店舗の写真は店舗の鍵、SNS の投稿は投稿の鍵を取った後に呼ぶ。既に解除されていれば false を返す
 */
export async function deleteMediaStop(
  tx: Tx,
  stop: MediaStop,
): Promise<boolean> {
  const [deleted] = await tx.$queryRaw<
    { provider: string | null; external_content_id: string | null }[]
  >`
    WITH stop AS (
      DELETE FROM restaurant_media_stops stop USING restaurant_media_stops lifted
      WHERE lifted.id = ${stop.id}::uuid AND (stop.id = lifted.id
        OR (stop.owner_store_id = lifted.owner_store_id AND stop.stopped_at = lifted.stopped_at))
      RETURNING stop.restaurant_id, stop.provider, stop.external_content_id, stop.stopped_at
    ), shown AS (
      UPDATE dish_media SET deleted_at = NULL, updated_at = now(), lock_no = dish_media.lock_no + 1
      FROM stop
      JOIN dish_media_external_embeddings dmee
        ON dmee.provider = stop.provider AND dmee.external_content_id = stop.external_content_id
      JOIN dishes d ON d.id = dmee.dish_id AND d.restaurant_id = stop.restaurant_id
      WHERE dish_media.id = dmee.dish_media_id AND dish_media.deleted_at = stop.stopped_at
    )
    SELECT provider, external_content_id FROM stop`;
  return deleted !== undefined;
}

// ---- 使われなくなった行 ----

/**
 * «食べたい» に保存する前に、投稿の行を読む。非表示の投稿なら false。投稿の行がまだ無い場合は true（呼び出し側の扱いに任せる）。
 * 保存が確定するまで FOR SHARE の鍵を持つため、店舗が同時に投稿を外しても、保存した投稿は «投稿» として残る
 */
export async function canSaveMedia(
  tx: Tx,
  dishMediaId: string,
): Promise<boolean> {
  const [media] = await tx.$queryRaw<{ is_hidden: boolean }[]>`
    SELECT deleted_at IS NOT NULL AS is_hidden FROM dish_media
    WHERE id = ${dishMediaId}::uuid FOR SHARE`;
  return !media?.is_hidden;
}

/** «食べたい» に保存した利用者（退会した利用者を除く）がいるか。`dm` は dish_media */
export const IS_SAVED_DM = Prisma.sql`EXISTS (
    SELECT 1 FROM reactions r JOIN users u ON u.id = r.user_id AND u.deleted_at IS NULL
    WHERE r.target_type = 'dish_media' AND r.target_id = dm.id::text AND r.action_type = 'save')`;
/** 利用者が使っている投稿か: «食べたい» に保存した利用者がいる、または口コミが付いている。`dm` は dish_media */
const IS_USED_BY_GUESTS_DM = Prisma.sql`(
  ${IS_SAVED_DM}
  OR EXISTS (SELECT 1 FROM dish_reviews dr
    WHERE dr.created_dish_media_id = dm.id AND dr.deleted_at IS NULL))`;

/**
 * 同じ店舗のほかの料理が使用しているか、口コミが付いているか（SQL の条件）。該当する行は、別の料理の種類へ移さずに複製する。
 */
export const isBoundToOthersSql = (
  mediaId: Prisma.Sql,
  storeId: Prisma.Sql,
  itemId: Prisma.Sql,
) => Prisma.sql`(EXISTS (SELECT 1 FROM restaurant_menu_item_media other
      JOIN restaurant_menu_items item ON item.id = other.menu_item_id AND item.owner_store_id = ${storeId}
      WHERE other.dish_media_id = ${mediaId} AND other.menu_item_id <> ${itemId})
    OR EXISTS (SELECT 1 FROM dish_reviews review
      WHERE review.created_dish_media_id = ${mediaId} AND review.deleted_at IS NULL))`;

/**
 * 利用者が使っているかを調べる前に、投稿の行の鍵を取る。別の文にする必要がある。1 つの文の中で鍵を待つと、待っている間に
 * 確定した «食べたい» の保存（FOR SHARE）が見えず、保存された投稿を非表示にする
 */
const waitForSaves = (tx: Tx, isTarget: Prisma.Sql) =>
  tx.$executeRaw`
    SELECT dm.id FROM dish_media dm
    WHERE ${isTarget} AND dm.deleted_at IS NULL ORDER BY dm.id FOR UPDATE`;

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
  await waitForSaves(
    tx,
    Prisma.sql`dm.id = ANY(${[...dishMediaIds]}::uuid[])
      AND ${storeId}::uuid IN (dm.owner_store_id, dm.added_by_store_id)`,
  );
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
 * 店舗が追加した SNS の投稿を、料理との対応にかかわらず外す。`only` を省略した場合は、すべての投稿（解約と、運営者の交代）。
 * 利用者が使っている投稿は、登録元を外して «投稿» として残し、ほかは非表示にする
 */
export async function releaseAddedPosts(
  tx: Tx,
  storeId: string,
  only?: string,
): Promise<void> {
  const isTarget = Prisma.sql`dm.added_by_store_id = ${storeId}::uuid ${
    only ? Prisma.sql`AND dm.id = ${only}::uuid` : Prisma.empty
  }`;
  await waitForSaves(tx, isTarget);
  await tx.$executeRaw`
    WITH added AS (
      SELECT dm.id, ${IS_USED_BY_GUESTS_DM} AS stays_as_post FROM dish_media dm
      WHERE ${isTarget} AND dm.deleted_at IS NULL
    )
    UPDATE dish_media SET
      deleted_at = CASE WHEN added.stays_as_post THEN NULL ELSE now() END,
      added_by_store_id = CASE WHEN added.stays_as_post THEN NULL ELSE dish_media.added_by_store_id END,
      updated_at = now(), lock_no = dish_media.lock_no + 1
    FROM added WHERE dish_media.id = added.id`;
}

/**
 * 前の運営者が追加した SNS の投稿の登録元を、新しい運営者に替える。releaseAddedPosts の後に呼ぶ。
 *
 * 【設計】
 * - 利用者が使っている投稿は、登録元を外す。ほかは非表示のままとする。前の運営者を登録元に残すと、前の運営者の
 *   操作で表示に戻り、新しい運営者は、同じ投稿を登録することも、料理の種類の変更で移すこともできないため。
 * - 非表示にした時刻も更新する。運営による停止と同じ時刻のままにすると、停止を解除したときに、新しい運営者が追加して
 *   いない投稿が、新しい運営者の投稿として表示される
 */
export async function handOverAddedPosts(
  tx: Tx,
  restaurantId: string,
  storeId: string,
): Promise<void> {
  await tx.$executeRaw`
    WITH added AS (
      SELECT dm.id, ${IS_USED_BY_GUESTS_DM} AS is_used
      FROM dish_media dm JOIN dishes d ON d.id = dm.dish_id
      WHERE d.restaurant_id = ${restaurantId}::uuid AND dm.added_by_store_id <> ${storeId}::uuid
    )
    UPDATE dish_media SET
      added_by_store_id = CASE WHEN added.is_used THEN NULL ELSE ${storeId}::uuid END,
      deleted_at = CASE WHEN added.is_used THEN dish_media.deleted_at ELSE now() END,
      updated_at = now(), lock_no = dish_media.lock_no + 1
    FROM added WHERE dish_media.id = added.id`;
}

/**
 * 同じ投稿をもう一度登録したときに、外された投稿と、ページを公開していない店舗が追加した投稿を、表示に戻す。
 * 登録元は、今回登録した店舗（`addedBy`）とする。利用者が登録した場合は null。戻した場合に true を返す。
 * 表示中の投稿は変えない。登録元を変えると、利用者が先に登録した投稿が、店舗が追加した投稿になるため。
 * 投稿者の ID がある投稿は、投稿者の投稿として戻す。1 つの行に、投稿者と登録元の店舗の両方は保存できない
 * （制約 dish_media_added_by_store_check）。現在の取り込みは、投稿者の ID を保存しない。
 * 投稿の鍵と、停止の記録の照合の後に呼ぶ
 */
export async function showPostAgain(
  tx: Tx,
  restaurantId: string,
  dishMediaId: string,
  addedBy: string | null,
): Promise<boolean> {
  const count = await tx.$executeRaw`
    UPDATE dish_media SET deleted_at = NULL,
      added_by_store_id = CASE WHEN user_id IS NULL THEN ${addedBy}::uuid END,
      updated_at = now(), lock_no = lock_no + 1
    WHERE id = ${dishMediaId}::uuid AND (deleted_at IS NOT NULL
      OR (added_by_store_id IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM restaurant_profiles page WHERE page.restaurant_id = ${restaurantId}::uuid
          AND page.owner_store_id = dish_media.added_by_store_id AND page.is_published)))`;
  return count > 0;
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
