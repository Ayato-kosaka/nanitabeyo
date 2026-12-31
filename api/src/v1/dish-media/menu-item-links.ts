// api/src/v1/dish-media/menu-item-links.ts
//
// #2246 投稿と、店舗が登録した料理の関連付け（`restaurant_menu_item_media` の author_post・store_post）。
//
// 【設計】
// - 関連付けは、投稿者か店舗が料理を選択した場合だけ行う。名称や種類の一致では行わない。
// - 投稿と同じ `dishes` の行（店舗 × 料理の種類）を指す料理だけを選択できる。誤った料理名を投稿に付けないため。
// - 投稿者の選択を優先する。投稿者が選択した投稿の関連付けを、店舗は変更できない。優先するのは、現在の運営者の、削除して
//   いない料理を選択している間だけ（IS_PRIOR_AUTHOR_LINK）。前の運営者の料理や、削除した料理の選択は、表示に使わないため。
// - ほかの店舗が追加した投稿には、店舗は料理を付けられない（店舗マスター 1 件に、前の運営者と現在の運営者がいる場合がある）。
// - 関連付けを変更する処理は、先に投稿の行をロックする。投稿者と店舗が同時に操作しても、両方の行を残さない。
//   店舗の操作は、その前に店舗の鍵と投稿の鍵を取る（store-media-writes.ts）。投稿者の選択は、店舗の操作を待たない。
// - 料理名を付ける条件は store-media.ts の IS_ITEM_OF_DM。種類が一致しない関連付けが残っていても、使わない。

import { Prisma } from '../../../../shared/prisma/client';
import type { MenuLanguage, Translations } from '@shared/domain/menu';
import { IS_ITEM_OF_DM, IS_LISTED_RMI, IS_ORDERABLE_RMI } from './store-media';
import { removeUnusedMedia } from './store-media-writes';

type Tx = Pick<Prisma.TransactionClient, '$queryRaw' | '$executeRaw'>;

export type LinkedMenuItem = { id: string; name: string };

const nameIn = (
  row: { name: string; translations: Translations },
  languages: readonly string[],
): string => {
  for (const language of languages) {
    if (language === 'ja') break;
    const name = row.translations[language as MenuLanguage]?.name;
    if (name) return name;
  }
  return row.name;
};

/** 素材・投稿ごとに、画面に表示する料理名。関連付いていない場合は入らない */
export async function findMenuItemsOf(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  dishMediaIds: readonly string[],
  languages: readonly string[],
): Promise<Map<string, LinkedMenuItem>> {
  if (dishMediaIds.length === 0) return new Map();
  const rows = await db.$queryRaw<
    {
      dish_media_id: string;
      id: string;
      name: string;
      translations: Translations;
    }[]
  >`
    SELECT DISTINCT ON (dm.id) dm.id AS dish_media_id, rmi.id, rmi.name, rmi.translations
    FROM dish_media dm
    JOIN restaurant_menu_item_media rmim ON rmim.dish_media_id = dm.id
    JOIN restaurant_menu_items rmi ON rmi.id = rmim.menu_item_id AND ${IS_ITEM_OF_DM}
    WHERE dm.id = ANY(${[...dishMediaIds]}::uuid[])
    /* 同じ素材を複数の料理に登録している場合は、売り切れでない料理を先にする */
    ORDER BY dm.id, (${IS_ORDERABLE_RMI}) DESC, rmim.sort_order, rmi.sort_order, rmi.id`;
  return new Map(
    rows.map((row) => [
      row.dish_media_id,
      { id: row.id, name: nameIn(row, languages) },
    ]),
  );
}

/** 投稿ごとの、関連付いた掲載中の料理の ID */
export async function findLinkedItemIds(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  dishMediaIds: readonly string[],
): Promise<Map<string, string[]>> {
  if (dishMediaIds.length === 0) return new Map();
  const rows = await db.$queryRaw<{ id: string; item_ids: string[] }[]>`
    SELECT dm.id, array_agg(rmi.id ORDER BY rmi.sort_order, rmi.id) AS item_ids
    FROM dish_media dm
    JOIN restaurant_menu_item_media rmim ON rmim.dish_media_id = dm.id
    JOIN restaurant_menu_items rmi ON rmi.id = rmim.menu_item_id AND ${IS_ITEM_OF_DM}
    WHERE dm.id = ANY(${[...dishMediaIds]}::uuid[])
    GROUP BY dm.id`;
  return new Map(rows.map((row) => [row.id, row.item_ids]));
}

/**
 * `author`（restaurant_menu_item_media）は、店舗の関連付けより優先する、投稿者の選択か。
 * 店舗の操作だけが使う。現在の運営者を調べるため、店舗向けのスキーマを読む
 */
export const IS_PRIOR_AUTHOR_LINK = Prisma.sql`(
  author.kind = 'author_post' AND EXISTS (
    SELECT 1 FROM restaurant_menu_items chosen
    JOIN business.stores operator ON operator.id = chosen.owner_store_id
      AND operator.restaurant_id = chosen.restaurant_id AND operator.verification_status = 'verified'
    WHERE chosen.id = author.menu_item_id AND chosen.deleted_at IS NULL))`;

type Post = {
  id: string;
  restaurant_id: string;
  dish_id: string;
  added_by_store_id: string | null;
};
/** 投稿の行をロックして読む。店舗の素材と、削除した投稿は対象にしない */
async function lockPost(tx: Tx, dishMediaId: string): Promise<Post | null> {
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM dish_media
    WHERE id = ${dishMediaId}::uuid AND deleted_at IS NULL AND owner_store_id IS NULL
    FOR NO KEY UPDATE`;
  if (locked.length === 0) return null;
  // 待っている間に確定した変更を読むため、ロックの後に別の文で読む
  const [post] = await tx.$queryRaw<Post[]>`
    SELECT dm.id, d.restaurant_id, dm.dish_id, dm.added_by_store_id
    FROM dish_media dm JOIN dishes d ON d.id = dm.dish_id
    WHERE dm.id = ${dishMediaId}::uuid`;
  return post;
}

export type LinkProblem = 'not_found' | 'category_mismatch' | 'by_author';

/** 投稿者による選択。null は取り消し。選択できるのは掲載中の料理だけ */
export async function linkByAuthor(
  tx: Tx,
  dishMediaId: string,
  userId: string,
  menuItemId: string | null,
): Promise<LinkProblem | null> {
  const post = await lockPost(tx, dishMediaId);
  if (!post) return 'not_found';
  if (menuItemId === null) {
    await tx.$executeRaw`
      DELETE FROM restaurant_menu_item_media
      WHERE dish_media_id = ${dishMediaId}::uuid AND kind = 'author_post'`;
    return null;
  }
  const [item] = await tx.$queryRaw<{ dish_id: string }[]>`
    SELECT rmi.dish_id FROM restaurant_menu_items rmi
    WHERE rmi.id = ${menuItemId}::uuid AND rmi.restaurant_id = ${post.restaurant_id}::uuid
      AND ${IS_LISTED_RMI}`;
  if (!item) return 'not_found';
  if (item.dish_id !== post.dish_id) return 'category_mismatch';
  const same = await tx.$queryRaw<unknown[]>`
    SELECT 1 FROM restaurant_menu_item_media
    WHERE dish_media_id = ${dishMediaId}::uuid AND menu_item_id = ${menuItemId}::uuid AND kind = 'author_post'`;
  // 店舗による関連付けも取り除く。投稿者が選択した料理だけに関連付ける
  await tx.$executeRaw`
    DELETE FROM restaurant_menu_item_media
    WHERE dish_media_id = ${dishMediaId}::uuid AND kind IN ('author_post', 'store_post')
      AND NOT (kind = 'author_post' AND menu_item_id = ${menuItemId}::uuid)`;
  if (same.length > 0) return null;
  await tx.$executeRaw`
    INSERT INTO restaurant_menu_item_media (menu_item_id, dish_media_id, kind, linked_by)
    VALUES (${menuItemId}::uuid, ${dishMediaId}::uuid, 'author_post', ${userId}::uuid)`;
  return null;
}

/**
 * 削除を取り消す料理を投稿者が選択している投稿から、削除の間に店舗が行った関連付けを取り除く。
 * 削除を取り消すと、投稿者の選択をもう一度優先するため
 */
export async function restoreAuthorChoices(
  tx: Tx,
  storeId: string,
  itemIds: readonly string[],
): Promise<void> {
  if (itemIds.length === 0) return;
  await tx.$executeRaw`
    DELETE FROM restaurant_menu_item_media link USING restaurant_menu_items item, restaurant_menu_item_media author
    WHERE author.menu_item_id = ANY(${[...itemIds]}::uuid[]) AND author.kind = 'author_post'
      AND link.dish_media_id = author.dish_media_id AND link.kind = 'store_post'
      AND item.id = link.menu_item_id AND item.owner_store_id = ${storeId}::uuid`;
}

export type StoreLinkResult =
  | { problem: LinkProblem; itemIds: string[] }
  | { linked: string[]; unlinked: string[] };
/**
 * 店舗による関連付け。`replaces` の場合は、渡した料理に含まれない店舗の関連付けを取り除く。
 * 非公開の料理にも関連付けられる（公開の前に準備できるようにするため）。
 */
export async function linkByStore(
  tx: Tx,
  store: { storeId: string; personId: string },
  dishMediaId: string,
  itemIds: readonly string[],
  replaces = false,
): Promise<StoreLinkResult> {
  const post = await lockPost(tx, dishMediaId);
  if (!post || (post.added_by_store_id ?? store.storeId) !== store.storeId)
    return { problem: 'not_found', itemIds: [] };
  const [author] = await tx.$queryRaw<{ item_id: string }[]>`
    SELECT author.menu_item_id AS item_id FROM restaurant_menu_item_media author
    WHERE author.dish_media_id = ${dishMediaId}::uuid AND ${IS_PRIOR_AUTHOR_LINK}`;
  const added = itemIds.filter((id) => id !== author?.item_id);
  if (added.length > 0 && author)
    return { problem: 'by_author', itemIds: added };
  const items = await tx.$queryRaw<{ id: string; dish_id: string | null }[]>`
    SELECT id, dish_id FROM restaurant_menu_items
    WHERE id = ANY(${added}::uuid[]) AND owner_store_id = ${store.storeId}::uuid
      AND restaurant_id = ${post.restaurant_id}::uuid AND deleted_at IS NULL`;
  if (items.length !== new Set(added).size)
    return { problem: 'not_found', itemIds: added };
  const mismatched = items.filter((item) => item.dish_id !== post.dish_id);
  if (mismatched.length > 0)
    return {
      problem: 'category_mismatch',
      itemIds: mismatched.map((item) => item.id),
    };
  const unlinked = replaces
    ? await unlinkByStore(tx, store.storeId, dishMediaId, { except: itemIds })
    : [];
  const linked = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO restaurant_menu_item_media (menu_item_id, dish_media_id, kind, linked_by)
    SELECT wanted.id, ${dishMediaId}::uuid, 'store_post', ${store.personId}::uuid
    FROM unnest(${added}::uuid[]) AS wanted(id)
    ON CONFLICT (menu_item_id, dish_media_id) DO NOTHING
    RETURNING menu_item_id AS id`;
  if (unlinked.length > 0)
    await removeUnusedMedia(tx, store.storeId, [dishMediaId]);
  return { linked: linked.map((row) => row.id), unlinked };
}

/**
 * 店舗が行った関連付けを取り除く。`only` の料理だけ、または `except` 以外の料理。取り除いた料理の ID を返す。
 * 呼び出し側は、続けて removeUnusedMedia を呼ぶ（どの料理からも外れた投稿を、店舗が追加した投稿として残さないため）
 */
export async function unlinkByStore(
  tx: Tx,
  storeId: string,
  dishMediaId: string,
  target: { only: string } | { except: readonly string[] },
): Promise<string[]> {
  const condition =
    'only' in target
      ? Prisma.sql`link.menu_item_id = ${target.only}::uuid`
      : Prisma.sql`link.menu_item_id <> ALL(${[...target.except]}::uuid[])`;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    DELETE FROM restaurant_menu_item_media link USING restaurant_menu_items item
    WHERE link.menu_item_id = item.id AND item.owner_store_id = ${storeId}::uuid
      AND link.dish_media_id = ${dishMediaId}::uuid AND link.kind = 'store_post'
      AND ${condition}
    RETURNING link.menu_item_id AS id`;
  return rows.map((row) => row.id);
}
