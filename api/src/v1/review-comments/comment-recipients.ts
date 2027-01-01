import {
  COMMENT_NOTICE,
  type CommentNoticeKind,
} from '@shared/domain/reviewComment';
import { Prisma, type PrismaClient } from '../../../../shared/prisma/client';
import { isBlockedBetween } from '../user-blocks/user-blocks';
import { IS_SHOWN_COMMENT } from './shown-comments';

type Db = Pick<PrismaClient, '$queryRaw'>;

/**
 * #2377 コメント 1 件を知らせる相手。レビューの投稿者と、返信先のコメントを書いた利用者。
 *
 * 【設計】
 * - 1 人に 1 件だけを知らせる。両方に当たる人には「返信」として知らせる。
 * - 自分が書いたもの、退会した人、ブロックした相手のもの、表示されていないコメントは知らせない。相手は、送る直前に読む。
 *   レビューの投稿者とブロックの関係にある人には、レビューごと表示していないため、返信も知らせない（#2402）。
 */
export function findCommentRecipients(
  db: Db,
  commentId: string,
): Promise<{ userId: string; kind: CommentNoticeKind }[]> {
  return db.$queryRaw`
    SELECT DISTINCT ON (told.user_id) told.user_id AS "userId", told.kind
    FROM dish_review_comments comment
    JOIN dish_reviews review ON review.id = comment.dish_review_id AND review.deleted_at IS NULL
    LEFT JOIN dish_review_comments parent ON parent.id = comment.parent_comment_id AND parent.deleted_at IS NULL
    CROSS JOIN LATERAL (VALUES
      (parent.user_id, 'reply', 1),
      (review.user_id, CASE WHEN comment.owner_store_id IS NOT NULL AND comment.parent_comment_id IS NULL
        THEN 'store_reply' ELSE 'comment' END, 2)) AS told(user_id, kind, priority)
    JOIN users recipient ON recipient.id = told.user_id AND recipient.deleted_at IS NULL
    WHERE comment.id = ${commentId}::uuid AND ${IS_SHOWN_COMMENT}
      AND told.user_id <> comment.written_by
      AND NOT ${isBlockedBetween(Prisma.sql`told.user_id`, Prisma.sql`comment.user_id`)}
      AND NOT ${isBlockedBetween(Prisma.sql`told.user_id`, Prisma.sql`review.user_id`)}
    ORDER BY told.user_id, told.priority`;
}

/** コメント 1 件につき、相手 1 人に 1 件 */
export const commentNoticeKey = (kind: CommentNoticeKind, commentId: string) =>
  `${COMMENT_NOTICE}:${kind}:${commentId}`;

/** #2403 プッシュ通知に付ける情報。アプリは、これを読んで、そのコメントを開く（app-expo の readCommentPush） */
export const commentPushData = (commentId: string) => ({
  type: COMMENT_NOTICE,
  commentId,
});

/** 通知の一覧に添える、コメントの付いたレビュー。読む人に表示していないコメントは返さない */
export function findNotifiedComments(
  db: Db,
  userId: string,
  commentIds: readonly string[],
): Promise<
  {
    id: string;
    reviewId: string;
    mediaId: string | null;
    ownerStoreId: string | null;
  }[]
> {
  if (commentIds.length === 0) return Promise.resolve([]);
  return db.$queryRaw`
    SELECT comment.id, review.id AS "reviewId", review.created_dish_media_id AS "mediaId",
      comment.owner_store_id AS "ownerStoreId"
    FROM dish_review_comments comment
    JOIN dish_reviews review ON review.id = comment.dish_review_id AND review.deleted_at IS NULL
    WHERE comment.id = ANY(${commentIds}::uuid[]) AND ${IS_SHOWN_COMMENT}
      AND NOT ${isBlockedBetween(Prisma.sql`${userId}::uuid`, Prisma.sql`comment.user_id`)}
      AND NOT ${isBlockedBetween(Prisma.sql`${userId}::uuid`, Prisma.sql`review.user_id`)}`;
}
