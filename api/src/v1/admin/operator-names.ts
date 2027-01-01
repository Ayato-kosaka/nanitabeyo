import type { PrismaClient } from '../../../../shared/prisma/client';

/**
 * #2380 対応した運営の担当者の氏名。対応の記録の列（resolved_by・reviewed_by など）にある ID から引く。
 *
 * 【設計】運営の登録（business.operators）には氏名の列が無い。店舗管理画面のメンバーの氏名を使い、
 * メンバーでない担当者は、アカウントの表示名を使う。どちらも無い担当者は含めない
 */
export async function findOperatorNames(
  db: Pick<PrismaClient, 'members' | 'users'>,
  ids: readonly (string | null)[],
): Promise<ReadonlyMap<string, string>> {
  const userIds = [...new Set(ids.filter((id) => id !== null))];
  if (userIds.length === 0) return new Map();
  const [users, members] = await Promise.all([
    db.users.findMany({
      where: { id: { in: userIds }, deleted_at: null },
      select: { id: true, display_name: true },
    }),
    db.members.findMany({
      where: { user_id: { in: userIds } },
      // 同じ人の行は、後の行を使う。複数の会社に登録がある場合は、利用中（active）の、最も古い登録の氏名とする
      orderBy: [{ status: 'desc' }, { created_at: 'desc' }],
      select: { user_id: true, display_name: true },
    }),
  ]);
  return new Map([
    ...users.flatMap(({ id, display_name: name }) =>
      name ? [[id, name] as const] : [],
    ),
    ...members.map((row) => [row.user_id, row.display_name] as const),
  ]);
}
