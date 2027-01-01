import { Prisma, type PrismaClient } from '../../../../shared/prisma/client';
import { isStoreMedia } from '../dish-media/store-media';

/**
 * #2402 利用者のブロック。**どちらかが相手をブロックしていれば、双方に、相手の投稿・レビュー・コメント・通知を表示しない。**
 *
 * 【設計】
 * - 保存先は reactions（`target_type = 'users'`・`action_type = 'block'`）。登録は端末から直接行う（app-expo/lib/reactions.ts）。
 * - 対象は、利用者本人が登録したものだけ。投稿者の居ない投稿・取り込んだレビュー・店舗の写真と動画・店舗の返信は、
 *   利用者のブロックで表示を変えない。
 * - 評価の平均・レビューの件数・いいねの件数からは除かない。見る人によって、料理の評価を変えないため。
 * - 一覧は、件数を切る前（LIMIT・ROW_NUMBER・DISTINCT ON の前）に除く。切った後に除くと、1 ページの件数が減り、
 *   代表に選んだ写真だけが欠けるため。
 * - 条件は、除く相手が居ないときは空になる。ブロックに関係しない利用者では、問い合わせが変わらない。
 * - 新しい読み取りで除くのを忘れると、blocked-user-read-boundary.spec.ts が失敗する。
 */

/** 利用者 1 人が登録したブロック */
export const userBlocksOf = (userId: string) => ({
  user_id: userId,
  target_type: 'users',
  action_type: 'block',
});

const IS_USER_BLOCK = Prisma.sql`block.target_type = 'users' AND block.action_type = 'block'`;

/** 2 人の利用者の、どちらかが相手をブロックしているか。同じ人どうしと、author が NULL（店舗・取り込み）の場合は対象にしない */
export const isBlockedBetween = (viewer: Prisma.Sql, author: Prisma.Sql) =>
  Prisma.sql`
  EXISTS (SELECT 1 FROM reactions block
    WHERE ${IS_USER_BLOCK} AND ${author} <> ${viewer} AND (
      (block.user_id = ${viewer} AND block.target_id = (${author})::text)
      OR (block.user_id = ${author} AND block.target_id = (${viewer})::text)))`;

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** userId とブロックの関係にある利用者の ID（isBlockedBetween と同じ定義）。本人は含めない */
export async function findBlockedUserIds(
  db: Pick<PrismaClient, '$queryRaw'>,
  userId: string,
): Promise<string[]> {
  const rows = await db.$queryRaw<{ id: string }[]>`
    SELECT block.target_id AS id FROM reactions block
      WHERE ${IS_USER_BLOCK} AND block.user_id = ${userId}::uuid
    UNION
    SELECT block.user_id::text FROM reactions block
      WHERE ${IS_USER_BLOCK} AND block.target_id = (${userId}::uuid)::text`;
  // target_id は端末が書く文字列で、利用者の ID とは限らない
  return rows
    .map(({ id }) => id)
    .filter((id) => id !== userId && UUID.test(id));
}

/** 生の SQL の WHERE に続ける条件。投稿（既定の別名は dm）から、この利用者たちの投稿を除く */
export const exceptPostsBy = (
  userIds: readonly string[],
  dm = Prisma.sql`dm`,
) =>
  userIds.length === 0
    ? Prisma.empty
    : Prisma.sql`
        AND (${isStoreMedia(dm)} OR ${dm}.user_id IS NULL OR ${dm}.user_id <> ALL(${[...userIds]}::uuid[]))`;

/** exceptPostsBy と同じ条件の、Prisma の where。既にある `OR` と混ざらないよう、`AND` で返す */
export const wherePostsExcept = (
  userIds: readonly string[],
): Prisma.dish_mediaWhereInput =>
  userIds.length === 0
    ? {}
    : {
        AND: [
          {
            OR: [
              { owner_store_id: { not: null } },
              { user_id: null },
              { user_id: { notIn: [...userIds] } },
            ],
          },
        ],
      };

/** レビューから、この利用者たちのレビューを除く。取り込んだレビュー（user_id が NULL）は除かない */
export const whereReviewsExcept = (
  userIds: readonly string[],
): Prisma.dish_reviewsWhereInput =>
  userIds.length === 0
    ? {}
    : {
        AND: [
          { OR: [{ user_id: null }, { user_id: { notIn: [...userIds] } }] },
        ],
      };
