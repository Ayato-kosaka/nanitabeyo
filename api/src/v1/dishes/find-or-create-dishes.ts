import type { Prisma } from '../../../../shared/prisma/client';

/**
 * #2377 店舗マスターの料理（dishes）を、料理の種類ごとに探し、無ければ作る。戻り値は、料理の種類の ID → dishes の ID。
 * 複数のリクエストが同時に同じ種類を登録しても失敗しないよう、先に登録を試みてから読む。
 * 存在しない種類は、外部キーの違反（REFERENCE_NOT_FOUND）になる
 */
export async function findOrCreateDishes(
  tx: Pick<Prisma.TransactionClient, 'dishes'>,
  restaurantId: string,
  categoryIds: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  // 同時に行われた 2 つの登録が互いに待ち合わないよう、順番をそろえる
  const ids = [...new Set(categoryIds)].sort();
  if (ids.length === 0) return new Map();
  await tx.dishes.createMany({
    data: ids.map((id) => ({ restaurant_id: restaurantId, category_id: id })),
    skipDuplicates: true,
  });
  const rows = await tx.dishes.findMany({
    where: { restaurant_id: restaurantId, category_id: { in: ids } },
    select: { id: true, category_id: true },
  });
  return new Map(rows.map((row) => [row.category_id, row.id]));
}
