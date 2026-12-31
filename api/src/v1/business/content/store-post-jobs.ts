import type { Tx } from '../../../core/business';
import { enqueueOutbox } from '../../../core/ledger';

/**
 * #2377 店舗の SNS の投稿について、変更の確定の後に行う処理。変更と同じトランザクションで送信の待ち行列（booking.outbox）
 * に加え、StorePostJobsService が行う。確定した後に `OutboxDispatcher.kick` を呼ぶ。
 */
export const POST_DETAILS_TOPIC = 'store_post.details';
export type PostDetailsJob = { dishMediaIds: string[] };
/** 1 回に読む投稿の件数。1 回の処理には時間の上限があるため、分けて加える */
const POSTS_PER_JOB = 5;

export const POST_DRAFTS_TOPIC = 'store_post.drafts';
export type PostDraftsJob = { personId: string };

/** 投稿先からサムネイルと再生の可否を読む。下書きから登録した投稿は、登録の時点では読んでいないため */
export async function enqueuePostDetails(
  tx: Tx,
  storeId: string,
  dishMediaIds: readonly string[],
): Promise<void> {
  const jobs: PostDetailsJob[] = [];
  for (let i = 0; i < dishMediaIds.length; i += POSTS_PER_JOB)
    jobs.push({ dishMediaIds: dishMediaIds.slice(i, i + POSTS_PER_JOB) });
  await enqueueOutbox(
    tx,
    storeId,
    jobs.map((payload) => ({ topic: POST_DETAILS_TOPIC, payload })),
  );
}

/**
 * 投稿者が料理の選択を変えた SNS の投稿について、店舗の下書きの登録を試みる。加えた場合は true を返す。
 *
 * 【設計】投稿者の操作は、店舗の操作の完了（店舗の鍵）を待たない。下書きの有無もここでは調べない。店舗の操作が
 * 途中の場合は、下書きがまだ見えないため、店舗の鍵を取った後に調べる
 */
export async function enqueueDraftPosts(
  tx: Tx,
  dishMediaId: string,
  personId: string,
): Promise<boolean> {
  const [store] = await tx.$queryRaw<{ id: string }[]>`
    SELECT store.id FROM dish_media_external_embeddings dmee
    JOIN dishes dish ON dish.id = dmee.dish_id
    JOIN business.stores store ON store.restaurant_id = dish.restaurant_id
      AND store.verification_status = 'verified'
    WHERE dmee.dish_media_id = ${dishMediaId}::uuid`;
  if (!store) return false;
  const payload: PostDraftsJob = { personId };
  await enqueueOutbox(tx, store.id, [{ topic: POST_DRAFTS_TOPIC, payload }]);
  return true;
}
