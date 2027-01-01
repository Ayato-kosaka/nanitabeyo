import {
  formatCompositeCursor,
  parseCompositeCursor,
} from '../../core/pagination/composite-cursor';
import { Prisma, type PrismaClient } from '../../../../shared/prisma/client';
import { isBlockedBetween } from '../user-blocks/user-blocks';

/** `comment`（dish_review_comments）を、書いた人・店舗・運営が削除しておらず、書いた人が退会していないか */
export const IS_KEPT_COMMENT = Prisma.sql`
  comment.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM users writer WHERE writer.id = comment.user_id AND writer.deleted_at IS NOT NULL)`;

/**
 * #2377 `comment` を、お客様に表示してよいか。一覧・店舗ページの返信・通知のすべてで、この条件を使う。
 *
 * 【設計】
 * - 削除されたレビューと、退会した人のレビューのコメントは、レビューと一緒に表示しない。
 * - 店舗の返信は、レビューの店舗のページを公開している運営者のものだけを表示する。運営者が替わると、前の運営者の返信は
 *   表示しない（新しい運営者の発言と誤解されるため）。
 * - 参照するのは一般向けのスキーマの表だけ。店舗向けのスキーマが無い DB でも動作する。
 */
export const IS_SHOWN_COMMENT = Prisma.sql`
  ${IS_KEPT_COMMENT}
  AND EXISTS (SELECT 1 FROM dish_reviews replied
    WHERE replied.id = comment.dish_review_id AND replied.deleted_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM users reviewer WHERE reviewer.id = replied.user_id AND reviewer.deleted_at IS NOT NULL))
  AND (comment.owner_store_id IS NULL OR EXISTS (
    SELECT 1 FROM dish_reviews replied
    JOIN dishes replied_dish ON replied_dish.id = replied.dish_id
    JOIN restaurant_profiles page ON page.restaurant_id = replied_dish.restaurant_id
      AND page.owner_store_id = comment.owner_store_id AND page.is_published
    WHERE replied.id = comment.dish_review_id))`;

/** 利用者 1 人に表示するコメント */
export const isShownTo = (userId: string) => Prisma.sql`
  ${IS_SHOWN_COMMENT} AND NOT ${isBlockedBetween(Prisma.sql`${userId}::uuid`, Prisma.sql`comment.user_id`)}`;

/** レビューごとの、見る人に表示できるコメントの件数。コメントの無いレビューは含まない */
export async function countShownComments(
  db: Pick<PrismaClient, '$queryRaw'>,
  reviewIds: readonly string[],
  viewerId: string | undefined,
): Promise<ReadonlyMap<string, number>> {
  if (reviewIds.length === 0) return new Map();
  const rows = await db.$queryRaw<{ id: string; count: number }[]>`
    SELECT comment.dish_review_id AS id, count(*)::int AS count
    FROM dish_review_comments comment
    WHERE comment.dish_review_id = ANY(${[...reviewIds]}::uuid[])
      AND ${viewerId ? isShownTo(viewerId) : IS_SHOWN_COMMENT}
    GROUP BY comment.dish_review_id`;
  return new Map(rows.map(({ id, count }) => [id, count]));
}

export type CommentRow = {
  id: string;
  user_id: string | null;
  owner_store_id: string | null;
  parent_comment_id: string | null;
  body: string;
  created_at: Date;
  /** 返信先も、同じ条件で表示しているか。レビューへの直接のコメントでは true */
  is_parent_shown: boolean;
};

/** レビュー 1 件のコメントのうち、条件 `visible` に合うものを、古い順に返す。only は、1 件だけを読むときの ID */
export async function readComments(
  db: Pick<PrismaClient, '$queryRaw'>,
  reviewId: string,
  visible: Prisma.Sql,
  { cursor, limit, only }: { cursor?: string; limit: number; only?: string },
): Promise<{ rows: CommentRow[]; nextCursor: string | null }> {
  const after = parseCompositeCursor(cursor);
  const found = await db.$queryRaw<CommentRow[]>`
    WITH shown AS (
      SELECT comment.id, comment.user_id, comment.owner_store_id, comment.parent_comment_id, comment.body,
        date_trunc('milliseconds', comment.created_at) AS created_at
      FROM dish_review_comments comment
      WHERE comment.dish_review_id = ${reviewId}::uuid AND ${visible})
    SELECT shown.*, shown.parent_comment_id IS NULL
      OR EXISTS (SELECT 1 FROM shown parent WHERE parent.id = shown.parent_comment_id) AS is_parent_shown
    FROM shown
    WHERE ${only ? Prisma.sql`shown.id = ${only}::uuid` : Prisma.sql`true`}
      ${after?.id ? Prisma.sql`AND (shown.created_at, shown.id::text) > (${after.at}, ${after.id})` : Prisma.empty}
    ORDER BY shown.created_at, shown.id::text LIMIT ${limit + 1}`;
  const rows = found.slice(0, limit);
  const last = rows.at(-1);
  return {
    rows,
    nextCursor:
      found.length > limit && last
        ? formatCompositeCursor(last.created_at, last.id)
        : null,
  };
}
