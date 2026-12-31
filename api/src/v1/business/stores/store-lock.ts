import { conflict, notFound, type Tx } from '../../../core/business';
import { lockStoreMedia } from '../../dish-media/store-media-writes';

/** 鍵を取った後に読んだ、店舗の状態 */
export type LockedStore = {
  storeId: string;
  /** 店舗マスターの ID。結び付いていない店舗（練習用・申請中）は null */
  restaurantId: string | null;
  /** 店舗マスターの現在の運営者（認証済みの店舗。店舗マスター 1 件に 1 件だけ）か */
  isOperator: boolean;
};

type LockOptions = {
  /** 閉店中の店舗も受け付ける（営業の再開の申請と、その承認だけ） */
  allowsClosed?: boolean;
};

/** 2 つ以上の店舗の鍵を取る。互いに待ち合わないように、ID の順に取る */
export async function lockStores(
  tx: Tx,
  storeIds: readonly string[],
): Promise<void> {
  for (const id of [...new Set(storeIds)].sort()) await lockStoreMedia(tx, id);
}

/**
 * #2377 店舗の鍵を取り、解約済みでないことを確かめる。料理・写真・投稿・店舗の SNS を変更する処理は、最初にこれを呼ぶ。
 *
 * 【設計】
 * - 状態は、必ず鍵を取った後に読む。解約と運営者の交代の処理も同じ鍵を取るため、鍵を待つ間に状態が変わる場合がある。
 *   解約の完了を待った操作をそのまま続けると、再開の後に、外した投稿や、削除した料理の投稿が表示に戻る。
 * - 続けて鍵を取る場合の順序は «店舗の鍵 → メニューの鍵（lockMenu）→ 投稿の鍵（lockPosts）→ 行» とする。
 */
export async function lockActiveStore(
  tx: Tx,
  storeId: string,
  { allowsClosed = false }: LockOptions = {},
): Promise<LockedStore> {
  await lockStoreMedia(tx, storeId);
  const store = await tx.stores.findUnique({
    where: { id: storeId },
    select: { restaurant_id: true, status: true, verification_status: true },
  });
  if (!store) throw notFound('NOT_FOUND');
  if (store.status === 'closed' && !allowsClosed)
    throw conflict('STORE_CLOSED');
  return {
    storeId,
    restaurantId: store.restaurant_id,
    isOperator:
      store.restaurant_id !== null && store.verification_status === 'verified',
  };
}

/**
 * 店舗マスターで共有する行（SNS の投稿、店舗の SNS・電話・公式サイト・営業時間、ページの公開、店名・閉店、
 * 報告への回答）を変更する処理が使う。現在の運営者でなければ拒否する
 */
export async function lockOperator(
  tx: Tx,
  storeId: string,
  restaurantId: string | null,
  options?: LockOptions,
): Promise<LockedStore & { restaurantId: string }> {
  const store = await lockActiveStore(tx, storeId, options);
  if (!store.isOperator || !restaurantId || store.restaurantId !== restaurantId)
    throw conflict('STORE_NOT_VERIFIED');
  return { ...store, restaurantId };
}
