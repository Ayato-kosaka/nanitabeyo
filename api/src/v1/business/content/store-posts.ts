import type { VideoDraftReason } from '@shared/contracts/storeVideos';
import { Prisma } from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';
import {
  IS_PRIOR_AUTHOR_LINK,
  linkByStore,
  type LinkProblem,
  type StoreLinkResult,
  unlinkByStore,
} from '../../dish-media/menu-item-links';
import {
  findStoppedPosts,
  lockPosts,
  type PostKey,
  releaseAddedPosts,
  removeUnusedMedia,
  showPostAgain,
  stopPost,
} from '../../dish-media/store-media-writes';
import { findOrCreateDishes } from '../../dishes/find-or-create-dishes';
import {
  type DraftPost,
  mergeDraftLinks,
  readDraftLinks,
  removeDraftLinks,
} from '../stores/draft-links';
import type { LockedStore } from '../stores/store-lock';
import { enqueuePostDetails } from './store-post-jobs';

/**
 * #2377 店舗が追加した SNS の投稿と、その下書き（`stores.draft_links` の posts）。
 *
 * 【設計】
 * - SNS の投稿の行（dish_media）は、店舗マスターで共有する。登録できるのは現在の運営者だけで、運営者ではない店舗の
 *   投稿は、その店舗の下書きに置く。下書きは、認証・再開のほか、料理の削除の取り消しと、種類の変更のときに登録を試みる。
 * - 登録できない投稿（料理が削除済み・種類が空欄か廃止、運営が停止、投稿者が自店の別の料理を選択）は、処理を止めずに
 *   下書きに残す。
 * - どの関数も、店舗の鍵（lockActiveStore）を取った後に、同じトランザクションの中で呼ぶ。
 */

type PostLocks = {
  /** 店舗が追加した投稿（表示していないものを含む）と、店舗の下書きの投稿 */
  storeIds?: readonly string[];
  /** 店舗の下書きの投稿だけ */
  draftsOf?: string;
  /** 料理に付いている投稿 */
  itemIds?: readonly string[];
  /** 投稿の ID（SNS の側の ID） */
  ids?: readonly string[];
};
/**
 * 1 つの処理で必要な投稿の鍵を、まとめて取る。行を変更する前に呼ぶ。
 * 下書きの登録（publishDraftPosts）まで行う処理は、下書きの投稿の鍵も、ここで一緒に取る。分けて取ると、投稿の ID の
 * 順にならず、ほかの処理と互いに待ち合う
 */
export async function lockRelatedPosts(
  tx: Tx,
  restaurantId: string,
  { storeIds = [], draftsOf, itemIds = [], ids = [] }: PostLocks,
): Promise<void> {
  const drafting = [...storeIds, ...(draftsOf ? [draftsOf] : [])];
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT dmee.external_content_id AS id
    FROM restaurant_menu_item_media link
    JOIN dish_media_external_embeddings dmee ON dmee.dish_media_id = link.dish_media_id
    WHERE link.menu_item_id = ANY(${[...itemIds]}::uuid[])
    UNION
    SELECT dmee.external_content_id
    FROM dish_media dm JOIN dish_media_external_embeddings dmee ON dmee.dish_media_id = dm.id
    WHERE dm.added_by_store_id = ANY(${[...storeIds]}::uuid[])
    UNION
    SELECT post ->> 'id' FROM business.stores store
    CROSS JOIN jsonb_array_elements(COALESCE(store.draft_links -> 'posts', '[]'::jsonb)) post
    WHERE store.id = ANY(${drafting}::uuid[])`;
  await lockPosts(tx, restaurantId, [...ids, ...rows.map((row) => row.id)]);
}

/** 渡した料理に付いている投稿と、この店舗の下書きの投稿の鍵を、まとめて取る。行を変更する前に呼ぶ */
export async function lockPostsOfItems(
  tx: Tx,
  store: LockedStore,
  itemIds: readonly string[],
): Promise<void> {
  if (!store.restaurantId) return;
  await lockRelatedPosts(tx, store.restaurantId, {
    itemIds,
    draftsOf: store.storeId,
  });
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

/** 投稿 1 件の鍵を取り、どの投稿かを返す。SNS の投稿でなければ何もしない */
async function lockPostOf(
  tx: Tx,
  dishMediaId: string,
): Promise<(PostKey & { restaurantId: string }) | null> {
  const post = await tx.dish_media_external_embeddings.findUnique({
    where: { dish_media_id: dishMediaId },
    select: {
      provider: true,
      external_content_id: true,
      dish_media: { select: { dishes: { select: { restaurant_id: true } } } },
    },
  });
  if (!post) return null;
  const { provider, external_content_id: externalContentId } = post;
  const restaurantId = post.dish_media.dishes.restaurant_id;
  await lockPosts(tx, restaurantId, [externalContentId]);
  return { provider, externalContentId, restaurantId };
}

/**
 * 運営による、店舗の投稿の掲載の停止。停止した投稿の店舗の ID を返す。店舗の投稿でない場合と、既に停止している場合は null。
 *
 * 【設計】
 * - 店舗の投稿は、店舗が追加して表示しているものと、解約中の運営者の下書きにあるものとする。解約の間は、お客様が使っている
 *   投稿だけがお客様の投稿として表示され、ほかは表示されない。どちらも、再開すると店舗の投稿に戻るため、停止の対象とする。
 * - 店舗は、投稿の鍵を取った後に調べる。解約・再開・交代の処理も同じ鍵を取り、完了すると、表示と下書きが入れ替わるため。
 */
export async function stopPostOfStore(
  tx: Tx,
  dishMediaId: string,
  by: { personId: string; reason: string },
): Promise<string | null> {
  const post = await lockPostOf(tx, dishMediaId);
  if (!post) return null;
  const { provider, externalContentId, restaurantId } = post;
  const [store] = await tx.$queryRaw<{ id: string }[]>`
    SELECT dm.added_by_store_id AS id FROM dish_media dm
    JOIN dishes dish ON dish.id = dm.dish_id
    JOIN dish_media_external_embeddings dmee ON dmee.dish_media_id = dm.id
    WHERE dish.restaurant_id = ${restaurantId}::uuid AND dmee.provider = ${provider}
      AND dmee.external_content_id = ${externalContentId}
      AND dm.deleted_at IS NULL AND dm.added_by_store_id IS NOT NULL
    UNION
    SELECT store.id FROM business.stores store ${DRAFT_POSTS_OF_CLOSED_OPERATORS}
      AND store.restaurant_id = ${restaurantId}::uuid AND post ->> 'provider' = ${provider}
      AND post ->> 'id' = ${externalContentId}`;
  if (!store) return null;
  return (await stopPost(tx, restaurantId, post, by)) ? store.id : null;
}

/** 解約中の運営者の `store` と、その下書きの投稿 `post`（jsonb）。`business.stores store` の後に続ける */
export const DRAFT_POSTS_OF_CLOSED_OPERATORS = Prisma.sql`
    CROSS JOIN jsonb_array_elements(COALESCE(store.draft_links -> 'posts', '[]'::jsonb)) post
    WHERE store.verification_status = 'verified' AND store.status = 'closed'`;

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
  const post = await lockPostOf(tx, dishMediaId);
  const unlinked = await unlinkByStore(tx, store.storeId, dishMediaId, {
    only: itemId,
  });
  if (unlinked.length > 0)
    await removeUnusedMedia(tx, store.storeId, [dishMediaId]);
  // 前の運営者が外した投稿を、再び認証されたときに登録しない
  if (post)
    await dropDraftPost(tx, store.storeId, post.externalContentId, itemId);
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
  await dropDrafts(
    tx,
    storeId,
    (post) =>
      post.id === externalContentId && 'item' in post && post.item === itemId,
  );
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

/** 条件に合う投稿を、下書きから取り除く */
export async function dropDrafts(
  tx: Tx,
  storeId: string,
  isDropped: (post: DraftPost) => boolean,
): Promise<void> {
  const posts = await readDraftPosts(tx, storeId);
  const left = posts.filter((post) => !isDropped(post));
  if (left.length < posts.length) await saveDraftPosts(tx, storeId, left);
}

/** 投稿を下書きに加える。同じ投稿を同じ料理（または同じ料理の種類）で既に持つ場合は加えない。加えた場合に true を返す */
export async function addDraftPosts(
  tx: Tx,
  storeId: string,
  added: readonly DraftPost[],
): Promise<boolean> {
  const posts = await readDraftPosts(tx, storeId);
  const known = new Set(posts.map(draftKey));
  const fresh = added.filter((post) => {
    const key = draftKey(post);
    return !known.has(key) && known.add(key);
  });
  if (fresh.length === 0) return false;
  await saveDraftPosts(tx, storeId, [...posts, ...fresh]);
  return true;
}
const draftKey = (post: DraftPost) =>
  JSON.stringify([
    post.provider,
    post.id,
    'item' in post ? ['item', post.item] : ['category', post.category],
  ]);

/**
 * 店舗が追加した投稿を、下書きに移してから外す。解約と、運営者の交代で使う。
 *
 * 【設計】
 * - 下書きに移すのは、料理との関連付けのすべて（削除した料理と、種類が空欄の料理を含む）と、表示中で、削除していない
 *   料理に付いていない投稿（料理の種類を保存する）である。削除した料理の分も移すのは、別の運営者が同じ投稿の行を
 *   変えた後に、料理の削除を取り消しても、投稿を戻せなくなるため。
 * - 料理との関連付けは消さない。再開した後に、写真とともにそのまま使う。
 */
export async function withdrawPosts(
  tx: Tx,
  restaurantId: string,
  storeId: string,
): Promise<void> {
  await lockRelatedPosts(tx, restaurantId, { storeIds: [storeId] });
  const rows = await tx.$queryRaw<
    {
      provider: string;
      id: string;
      url: string;
      item: string | null;
      category: string;
    }[]
  >`
    WITH added AS (
      SELECT dm.id AS dish_media_id, dm.dish_id, dm.deleted_at, dm.created_at, dish.category_id AS category,
        dmee.provider, dmee.external_content_id AS id, dmee.canonical_url AS url
      FROM dish_media dm JOIN dishes dish ON dish.id = dm.dish_id
      JOIN dish_media_external_embeddings dmee ON dmee.dish_media_id = dm.id
      WHERE dm.added_by_store_id = ${storeId}::uuid AND dish.restaurant_id = ${restaurantId}::uuid
    ), chosen AS (
      SELECT link.dish_media_id, item.id AS item, item.deleted_at FROM added
      JOIN restaurant_menu_item_media link ON link.dish_media_id = added.dish_media_id
      JOIN restaurant_menu_items item ON item.id = link.menu_item_id
      WHERE item.owner_store_id = ${storeId}::uuid AND (item.dish_id IS NULL OR item.dish_id = added.dish_id)
    )
    SELECT target.item, added.provider, added.id, added.url, added.category FROM added
    CROSS JOIN LATERAL (
      SELECT chosen.item FROM chosen WHERE chosen.dish_media_id = added.dish_media_id
      UNION ALL
      SELECT NULL WHERE added.deleted_at IS NULL AND NOT EXISTS (
        SELECT 1 FROM chosen WHERE chosen.dish_media_id = added.dish_media_id AND chosen.deleted_at IS NULL)
    ) target
    ORDER BY added.created_at, added.dish_media_id, target.item`;
  await addDraftPosts(
    tx,
    storeId,
    rows.map(({ provider, id, url, item, category }) => ({
      provider,
      id,
      url,
      ...(item ? { item } : { category }),
    })),
  );
  await releaseAddedPosts(tx, storeId);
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
 * 下書きの投稿を、共有の行に登録する。登録できない投稿は下書きに残す。解約済みの店舗では呼ばない。
 * 運営者ではない店舗では、同じ投稿を同じ料理の種類で «料理なし» と «料理あり» の両方に持つ場合に、«料理あり» だけを残す。
 * 登録した投稿のサムネイルは、確定の後に取得する。その処理を加えた場合に true を返すため、確定した後に
 * `OutboxDispatcher.kick` を呼ぶ
 */
export async function publishDraftPosts(
  tx: Tx,
  store: LockedStore,
  personId: string,
): Promise<boolean> {
  const { storeId, restaurantId, isOperator } = store;
  const posts = await readDraftPosts(tx, storeId);
  if (posts.length === 0) return false;
  // 料理の種類と停止の記録は、すべての投稿の鍵を取った後に読む
  if (isOperator && restaurantId)
    await lockPosts(
      tx,
      restaurantId,
      posts.map((post) => post.id),
    );
  const drafts = await resolveDrafts(tx, restaurantId, posts);
  const keyOf = (post: DraftPost, categoryId: string | null) =>
    `${post.provider} ${post.id} ${categoryId}`;
  const chosen = new Set(
    drafts.flatMap(({ post, categoryId }) =>
      'item' in post ? keyOf(post, categoryId) : [],
    ),
  );
  const left: DraftPost[] = [];
  const registeredIds = new Set<string>();
  for (const { post, itemId, categoryId, problem } of drafts) {
    if ('category' in post && chosen.has(keyOf(post, post.category))) continue;
    const canRegister = isOperator && restaurantId && categoryId && !problem;
    const registered =
      canRegister &&
      (await registerPost(tx, { storeId, restaurantId, personId }, post, {
        categoryId,
        itemId,
      }));
    // 照合の後に投稿者が別の料理を選択すると、料理に付けられない。店舗の選択を失わないように、下書きに残す
    if (!registered || registered.linkProblem) left.push(post);
    if (registered) registeredIds.add(registered.dishMediaId);
  }
  if (left.length < posts.length) await saveDraftPosts(tx, storeId, left);
  const unread = await tx.dish_media.findMany({
    where: {
      id: { in: [...registeredIds] },
      deleted_at: null,
      thumbnail_path: '',
    },
    select: { id: true },
  });
  await enqueuePostDetails(
    tx,
    storeId,
    unread.map((row) => row.id),
  );
  return unread.length > 0;
}

export const readDraftPosts = async (
  tx: Tx,
  storeId: string,
): Promise<DraftPost[]> => (await readDraftLinks(tx, storeId)).posts ?? [];

const saveDraftPosts = (
  tx: Tx,
  storeId: string,
  posts: readonly DraftPost[],
): Promise<void> =>
  posts.length > 0
    ? mergeDraftLinks(tx, storeId, { posts: [...posts] })
    : removeDraftLinks(tx, storeId, ['posts']);

export type ResolvedDraft = {
  post: DraftPost;
  /** 選択した料理。料理を選択していない場合と、料理を削除した場合は null */
  itemId: string | null;
  /** 投稿を登録する料理の種類。料理を選択した投稿は、その料理の今の種類とする */
  categoryId: string | null;
  /** 登録できない理由。無ければ null */
  problem: Exclude<VideoDraftReason, 'pending'> | null;
};
/** 下書きの投稿を登録する料理の種類と、登録できない理由を調べる。登録の処理と、店舗の一覧の表示で使う */
export async function resolveDrafts(
  tx: Tx,
  restaurantId: string | null,
  posts: readonly DraftPost[],
): Promise<ResolvedDraft[]> {
  const items = await tx.restaurant_menu_items.findMany({
    where: {
      id: { in: posts.flatMap((post) => ('item' in post ? post.item : [])) },
      deleted_at: null,
    },
    select: { id: true, dishes: { select: { category_id: true } } },
  });
  const categories = await tx.dish_categories.findMany({
    where: {
      id: {
        in: posts.flatMap((post) => ('category' in post ? post.category : [])),
      },
    },
    select: { id: true },
  });
  const stopped = restaurantId
    ? await findStoppedPosts(
        tx,
        restaurantId,
        posts.map((post) => ({
          provider: post.provider,
          externalContentId: post.id,
        })),
      )
    : [];
  const heldByAuthor = await findPostsOfAuthors(tx, posts);
  const ofItem = new Map(
    items.map((item) => [item.id, item.dishes?.category_id ?? null]),
  );
  const known = new Set(categories.map((row) => row.id));
  return posts.map((post) => {
    const categoryId =
      'item' in post
        ? (ofItem.get(post.item) ?? null)
        : known.has(post.category)
          ? post.category
          : null;
    const isStopped = stopped.some(
      (one) =>
        one.provider === post.provider && one.externalContentId === post.id,
    );
    const itemId = 'item' in post && ofItem.has(post.item) ? post.item : null;
    const problem = isStopped
      ? ('stopped' as const)
      : 'item' in post && !itemId
        ? ('item_deleted' as const)
        : categoryId === null
          ? ('no_category' as const)
          : heldByAuthor.has(draftKey(post))
            ? ('by_author' as const)
            : null;
    return { post, itemId, categoryId, problem };
  });
}

/** 投稿者が、同じ店舗の別の料理を選択している下書き（draftKey）。店舗の選択では付け替えられない */
async function findPostsOfAuthors(
  tx: Tx,
  posts: readonly DraftPost[],
): Promise<ReadonlySet<string>> {
  const chosen = posts.flatMap((post) => ('item' in post ? post : []));
  if (chosen.length === 0) return new Set();
  const rows = await tx.$queryRaw<
    { provider: string; id: string; item: string }[]
  >`
    SELECT draft.provider, draft.id, draft.item
    FROM unnest(${chosen.map((post) => post.provider)}::text[], ${chosen.map((post) => post.id)}::text[],
      ${chosen.map((post) => post.item)}::uuid[]) AS draft(provider, id, item)
    JOIN restaurant_menu_items item ON item.id = draft.item
    JOIN dish_media_external_embeddings dmee ON dmee.provider = draft.provider
      AND dmee.external_content_id = draft.id AND dmee.dish_id = item.dish_id
    JOIN restaurant_menu_item_media author ON author.dish_media_id = dmee.dish_media_id
      AND author.menu_item_id <> item.id AND ${IS_PRIOR_AUTHOR_LINK}
    JOIN restaurant_menu_items other ON other.id = author.menu_item_id AND other.owner_store_id = item.owner_store_id`;
  return new Set(rows.map((row) => draftKey({ ...row, url: '' })));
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
): Promise<{
  dishMediaId: string;
  /** この店舗が追加した投稿として、新しく表示したか。すでに表示中の投稿では false */
  isAdded: boolean;
  /** 選択した料理に付けられなかった理由 */
  linkProblem: LinkProblem | null;
}> {
  const dishes = await findOrCreateDishes(tx, restaurantId, [categoryId]);
  const dishId = dishes.get(categoryId) as string;
  const known = await tx.dish_media_external_embeddings.findFirst({
    where: {
      provider: post.provider,
      external_content_id: post.id,
      dish_id: dishId,
    },
    select: { dish_media_id: true },
  });
  let dishMediaId = known?.dish_media_id;
  let isAdded = true;
  if (dishMediaId)
    isAdded = await showPostAgain(tx, restaurantId, dishMediaId, storeId);
  else {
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
  }
  const linked =
    itemId &&
    (await linkByStore(tx, { storeId, personId }, dishMediaId, [itemId]));
  return {
    dishMediaId,
    isAdded,
    linkProblem: linked && 'problem' in linked ? linked.problem : null,
  };
}
