import type { Tx } from '../../../core/business';
import {
  linkByStore,
  type StoreLinkResult,
  unlinkByStore,
} from '../../dish-media/menu-item-links';
import {
  isStoppedPost,
  lockPosts,
  removeUnusedMedia,
} from '../../dish-media/store-media-writes';
import { findOrCreateDishes } from '../../dishes/find-or-create-dishes';
import type { LockedStore } from '../stores/store-lock';
import type { DraftPost } from '../stores/store-publisher';

/**
 * #2377 店舗が追加した SNS の投稿と、その下書き（`stores.draft_links` の posts）。
 *
 * 【設計】
 * - SNS の投稿の行（dish_media）は、店舗マスターで共有する。登録できるのは現在の運営者だけで、運営者ではない店舗の
 *   投稿は、その店舗の下書きに置く。下書きは、認証・再開のほか、料理の削除の取り消しと、種類の変更のときに登録を試みる。
 * - 登録できない投稿（料理が削除済み・種類が空欄か廃止、運営が停止）は、処理を止めずに下書きに残す。
 * - どの関数も、店舗の鍵（lockActiveStore）を取った後に、同じトランザクションの中で呼ぶ。
 */

/** 渡した料理に付いている投稿と、この店舗の下書きの投稿の鍵を、まとめて取る。行を変更する前に呼ぶ */
export async function lockPostsOfItems(
  tx: Tx,
  store: LockedStore,
  itemIds: readonly string[],
): Promise<void> {
  if (!store.restaurantId) return;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT dmee.external_content_id AS id
    FROM restaurant_menu_item_media link
    JOIN dish_media_external_embeddings dmee ON dmee.dish_media_id = link.dish_media_id
    WHERE link.menu_item_id = ANY(${[...itemIds]}::uuid[])
    UNION
    SELECT post ->> 'id' FROM business.stores store
    CROSS JOIN jsonb_array_elements(COALESCE(store.draft_links -> 'posts', '[]'::jsonb)) post
    WHERE store.id = ${store.storeId}::uuid`;
  await lockPosts(
    tx,
    store.restaurantId,
    rows.map((row) => row.id),
  );
}

/**
 * 削除した料理に付いていた、店舗が追加した投稿を外す。料理の行を変更した後に呼ぶ。料理との対応は、削除の取り消しのために残す。
 * 店舗の写真・動画は対象にしない（料理と同時に一覧から外れ、対応が残る間は非表示にしないため）
 */
export async function hidePostsOfDeletedItems(
  tx: Tx,
  storeId: string,
  itemIds: readonly string[],
): Promise<void> {
  if (itemIds.length === 0) return;
  const links = await tx.restaurant_menu_item_media.findMany({
    where: {
      menu_item_id: { in: [...itemIds] },
      dish_media: { is: { added_by_store_id: { not: null } } },
    },
    select: { dish_media_id: true },
  });
  await removeUnusedMedia(tx, storeId, [
    ...new Set(links.map((link) => link.dish_media_id)),
  ]);
}

/** 投稿 1 件の鍵を取る。SNS の投稿でなければ何もしない */
async function lockPostOf(tx: Tx, dishMediaId: string): Promise<string | null> {
  const post = await tx.dish_media_external_embeddings.findUnique({
    where: { dish_media_id: dishMediaId },
    select: {
      external_content_id: true,
      dish_media: { select: { dishes: { select: { restaurant_id: true } } } },
    },
  });
  if (!post) return null;
  await lockPosts(tx, post.dish_media.dishes.restaurant_id, [
    post.external_content_id,
  ]);
  return post.external_content_id;
}

/** 表示中の投稿を、店舗が料理に付ける */
export async function attachPost(
  tx: Tx,
  store: LockedStore,
  personId: string,
  itemId: string,
  dishMediaId: string,
): Promise<StoreLinkResult> {
  await lockPostOf(tx, dishMediaId);
  return linkByStore(tx, { storeId: store.storeId, personId }, dishMediaId, [
    itemId,
  ]);
}

/** 料理から投稿を外す。外した料理の ID を返す（付いていなければ空） */
export async function detachPost(
  tx: Tx,
  store: LockedStore,
  itemId: string,
  dishMediaId: string,
): Promise<string[]> {
  const externalContentId = await lockPostOf(tx, dishMediaId);
  const unlinked = await unlinkByStore(tx, store.storeId, dishMediaId, {
    only: itemId,
  });
  if (unlinked.length > 0)
    await removeUnusedMedia(tx, store.storeId, [dishMediaId]);
  // 前の運営者が外した投稿を、再び認証されたときに登録しない
  if (externalContentId)
    await dropDraftPost(tx, store.storeId, externalContentId, itemId);
  return unlinked;
}

/**
 * 下書きの投稿を、選択していた料理から外す。その料理と同じ投稿との関連付けは、別の種類の行にあるものも含めて消す。
 * 運営者ではない間に料理の種類を変えると、前の種類の行との関連付けが残るため。残すと、外した投稿が再び表示される
 */
export async function dropDraftPost(
  tx: Tx,
  storeId: string,
  externalContentId: string,
  itemId: string,
): Promise<void> {
  await tx.$executeRaw`
    UPDATE business.stores SET draft_links = jsonb_set(draft_links, '{posts}', COALESCE((
      SELECT jsonb_agg(post) FROM jsonb_array_elements(draft_links -> 'posts') post
      WHERE post ->> 'id' <> ${externalContentId} OR post ->> 'item' IS DISTINCT FROM ${itemId}), '[]'::jsonb))
    WHERE id = ${storeId}::uuid AND draft_links -> 'posts' IS NOT NULL`;
  const rows = await tx.$queryRaw<{ id: string }[]>`
    DELETE FROM restaurant_menu_item_media link USING dish_media_external_embeddings dmee
    WHERE link.menu_item_id = ${itemId}::uuid AND dmee.dish_media_id = link.dish_media_id
      AND dmee.external_content_id = ${externalContentId} AND link.kind = 'store_post'
    RETURNING link.dish_media_id AS id`;
  await removeUnusedMedia(
    tx,
    storeId,
    rows.map((row) => row.id),
  );
}

/** 複製した料理に、元の料理を選択していた下書きの投稿を引き継ぐ */
export async function copyDraftPosts(
  tx: Tx,
  storeId: string,
  copies: readonly { sourceId: string; id: string }[],
): Promise<void> {
  await tx.$executeRaw`
    UPDATE business.stores store SET draft_links = jsonb_set(store.draft_links, '{posts}',
      store.draft_links -> 'posts' || added.posts)
    FROM (
      SELECT jsonb_agg(post || jsonb_build_object('item', copy.id)) AS posts
      FROM business.stores source
      CROSS JOIN jsonb_array_elements(COALESCE(source.draft_links -> 'posts', '[]'::jsonb)) post
      JOIN unnest(${copies.map((copy) => copy.id)}::text[], ${copies.map((copy) => copy.sourceId)}::text[])
        AS copy(id, source_id) ON copy.source_id = post ->> 'item'
      WHERE source.id = ${storeId}::uuid
    ) added
    WHERE store.id = ${storeId}::uuid AND added.posts IS NOT NULL`;
}

/**
 * 下書きの投稿を、共有の行に登録する。登録できない投稿は下書きに残す。
 * 運営者ではない店舗では、同じ投稿を同じ料理の種類で «料理なし» と «料理あり» の両方に持つ場合に、«料理あり» だけを残す
 */
export async function publishDraftPosts(
  tx: Tx,
  store: LockedStore,
  personId: string,
): Promise<void> {
  const { storeId, restaurantId, isOperator } = store;
  const posts = await readDraftPosts(tx, storeId);
  if (posts.length === 0) return;
  const categoryOf = await findCategories(tx, posts);
  const chosen = new Set(
    posts.flatMap((post) =>
      'item' in post ? `${post.id} ${categoryOf(post)}` : [],
    ),
  );
  const merged = posts.filter(
    (post) => 'item' in post || !chosen.has(`${post.id} ${post.category}`),
  );
  const left: DraftPost[] = [];
  if (isOperator && restaurantId) {
    await lockPosts(
      tx,
      restaurantId,
      merged.map((post) => post.id),
    );
    for (const post of merged) {
      const categoryId = categoryOf(post);
      const key = { provider: post.provider, externalContentId: post.id };
      if (!categoryId || (await isStoppedPost(tx, restaurantId, key)))
        left.push(post);
      else
        await registerPost(tx, { ...store, restaurantId, personId }, post, {
          categoryId,
          itemId: 'item' in post ? post.item : null,
        });
    }
  } else left.push(...merged);
  if (left.length === posts.length) return;
  await tx.$executeRaw`
    UPDATE business.stores SET draft_links = CASE WHEN ${left.length} = 0 THEN draft_links - 'posts'
      ELSE jsonb_set(draft_links, '{posts}', ${JSON.stringify(left)}::jsonb) END
    WHERE id = ${storeId}::uuid`;
}

async function readDraftPosts(tx: Tx, storeId: string): Promise<DraftPost[]> {
  const [row] = await tx.$queryRaw<{ posts: DraftPost[] | null }[]>`
    SELECT draft_links -> 'posts' AS posts FROM business.stores WHERE id = ${storeId}::uuid`;
  return row?.posts ?? [];
}

/** 投稿を登録する料理の種類。料理を選択した投稿は、その料理の今の種類とする。登録できない場合は null */
async function findCategories(
  tx: Tx,
  posts: readonly DraftPost[],
): Promise<(post: DraftPost) => string | null> {
  const [items, categories] = await Promise.all([
    tx.restaurant_menu_items.findMany({
      where: {
        id: { in: posts.flatMap((post) => ('item' in post ? post.item : [])) },
        deleted_at: null,
      },
      select: { id: true, dishes: { select: { category_id: true } } },
    }),
    tx.dish_categories.findMany({
      where: {
        id: {
          in: posts.flatMap((post) =>
            'category' in post ? post.category : [],
          ),
        },
      },
      select: { id: true },
    }),
  ]);
  const ofItem = new Map(
    items.map((item) => [item.id, item.dishes?.category_id ?? null]),
  );
  const known = new Set(categories.map((row) => row.id));
  return (post) =>
    'item' in post
      ? (ofItem.get(post.item) ?? null)
      : known.has(post.category)
        ? post.category
        : null;
}

type Registrant = { storeId: string; restaurantId: string; personId: string };
/**
 * 現在の運営者が追加した投稿の行を用意し、選択した料理に付ける。投稿の鍵と、停止の記録の照合の後に呼ぶ。
 *
 * 【設計】同じ料理の種類に同じ投稿の行があれば、それを使う。表示中の投稿は、登録元を変えない（利用者が先に登録した投稿を、
 * 店舗の投稿としないため）。外された投稿と、ページを公開していない店舗が追加した投稿は、この店舗を登録元として表示に戻す。
 */
export async function registerPost(
  tx: Tx,
  { storeId, restaurantId, personId }: Registrant,
  post: Pick<DraftPost, 'provider' | 'id' | 'url'>,
  { categoryId, itemId }: { categoryId: string; itemId: string | null },
): Promise<string> {
  const dishes = await findOrCreateDishes(tx, restaurantId, [categoryId]);
  const dishId = dishes.get(categoryId) as string;
  const [known] = await tx.$queryRaw<{ id: string; is_shown: boolean }[]>`
    SELECT dm.id, dm.deleted_at IS NULL AND (dm.added_by_store_id IS NULL OR EXISTS (
      SELECT 1 FROM restaurant_profiles page WHERE page.restaurant_id = ${restaurantId}::uuid
        AND page.owner_store_id = dm.added_by_store_id AND page.is_published)) AS is_shown
    FROM dish_media_external_embeddings dmee JOIN dish_media dm ON dm.id = dmee.dish_media_id
    WHERE dmee.provider = ${post.provider} AND dmee.external_content_id = ${post.id}
      AND dmee.dish_id = ${dishId}::uuid`;
  let dishMediaId = known?.id;
  if (!dishMediaId) {
    const created = await tx.dish_media.create({
      data: {
        dish_id: dishId,
        added_by_store_id: storeId,
        media_type: 'image',
        thumbnail_path: '',
        media_processing_status: 'completed',
        thumbnail_processing_status: 'completed',
        render_type: 'external_embed',
      },
      select: { id: true },
    });
    dishMediaId = created.id;
    await tx.dish_media_external_embeddings.create({
      data: {
        dish_media_id: dishMediaId,
        dish_id: dishId,
        provider: post.provider,
        external_content_id: post.id,
        canonical_url: post.url,
      },
      select: { dish_media_id: true },
    });
  } else if (!known.is_shown)
    await tx.dish_media.update({
      where: { id: dishMediaId },
      data: {
        deleted_at: null,
        added_by_store_id: storeId,
        updated_at: new Date(),
        lock_no: { increment: 1 },
      },
      select: { id: true },
    });
  if (itemId)
    await linkByStore(tx, { storeId, personId }, dishMediaId, [itemId]);
  return dishMediaId;
}
