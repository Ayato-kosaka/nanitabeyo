import { toInstant, toServiceTime } from '@shared/domain/serviceDate';
import { Prisma } from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';

/** 店の時計。«いつの営業日か» を SQL と TypeScript の両方で同じに数えるために要る値 */
export type StoreDay = {
  timeZone: string;
  dayEndHour: number;
  /** いまの営業日 */
  today: string;
};

export async function readStoreDay(
  db: Tx,
  store: { storeId: string; timezone: string },
  nowMs = Date.now(),
): Promise<StoreDay> {
  const settings = await db.store_settings.findUnique({
    where: { store_id: store.storeId },
    select: { day_end_hour: true },
  });
  const dayEndHour = settings?.day_end_hour ?? 29;
  const { serviceDate: today } = toServiceTime(
    new Date(nowMs),
    store.timezone,
    dayEndHour,
  );
  return { timeZone: store.timezone, dayEndHour, today };
}

/** その営業日が始まる瞬間 */
export const dayStart = (day: StoreDay, date: string): Date =>
  toInstant(date, (day.dayEndHour - 24) * 60, day.timeZone);

/** timestamptz の列 → 営業日（date） */
export const serviceDateSql = (day: StoreDay, column: Prisma.Sql) =>
  Prisma.sql`((${column} AT TIME ZONE ${day.timeZone}) - make_interval(hours => ${day.dayEndHour - 24}::int))::date`;

export const dateSql = (date: string) => Prisma.sql`${date}::text::date`;

/** 来店したステータス */
export const VISITED = Prisma.sql`('seated', 'paid', 'left')`;
