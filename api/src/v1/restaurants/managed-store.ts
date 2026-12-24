import type { Prisma } from '../../../../shared/prisma/client';

/**
 * 店向けの表（business.stores）が、この DB にあって読めるか。
 *
 * 【設計】一般向けの API は、店向けの表がまだ無い DB でも動かなければならない。無い表を読むと
 * トランザクションごと失敗して店のページが開かなくなるので、先にカタログで確かめる
 * （to_regclass は、スキーマの権限が無いときに null ではなく例外になる）。
 * 一度あると分かれば聞き直さない。
 */
let isReady = false;
export async function hasBusinessStores(
  tx: Prisma.TransactionClient,
): Promise<boolean> {
  if (isReady) return true;
  const rows = await tx.$queryRaw<{ ok: boolean }[]>`
    SELECT has_schema_privilege(ns.oid, 'USAGE') AND has_table_privilege(tbl.oid, 'SELECT') AS ok
    FROM pg_catalog.pg_class tbl
    JOIN pg_catalog.pg_namespace ns ON ns.oid = tbl.relnamespace
    WHERE ns.nspname = 'business' AND tbl.relname = 'stores'`;
  isReady = rows[0]?.ok === true;
  return isReady;
}

/** 持ち主の確かめが済んでいて、閉店していない店か */
export async function isManagedByStore(
  tx: Prisma.TransactionClient,
  restaurantId: string,
): Promise<boolean> {
  if (!(await hasBusinessStores(tx))) return false;
  const store = await tx.stores.findFirst({
    where: {
      restaurant_id: restaurantId,
      verification_status: 'verified',
      status: { not: 'closed' },
    },
    select: { id: true },
  });
  return store !== null;
}
