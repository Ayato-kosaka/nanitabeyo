import type { Prisma } from '../../../../../shared/prisma/client';

/** #2194 店舗の名前。店舗が決めた呼び名が無ければ、店舗マスターの名前 */
export const STORE_NAME = {
  display_name: true,
  restaurants: { select: { name: true } },
} satisfies Prisma.storesSelect;
export const storeNameOf = (
  row: Prisma.storesGetPayload<{ select: typeof STORE_NAME }>,
): string => row.display_name ?? row.restaurants?.name ?? '';
