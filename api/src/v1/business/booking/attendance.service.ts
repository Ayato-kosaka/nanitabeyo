import { Injectable } from '@nestjs/common';
import type { AttendanceOutlook } from '@shared/contracts/booking';
import {
  attendanceBasis,
  type AttendanceConditions,
  type AttendanceRecord,
} from '@shared/domain/attendance';
import { Prisma } from '../../../../../shared/prisma/client';
import { BusinessTransaction, type StoreContext } from '../../../core/business';

const { sql } = Prisma;
/** さかのぼる日数。季節をひと回りさせる */
const HISTORY_DAYS = 365;
/** 1 年ぶんを数えるのは、混む店では 10 万行を読む。きのうまでの実績なので、しばらく使い回す */
const KEPT_MS = 10 * 60_000;
const KEPT_STORES = 1_000;

/** 予約したときに分かっていたことだけで分ける。過去の予約とこれからの予約で、必ず同じ式を使う */
const conditionsOf = (timeZone: string) => {
  const days = sql`(res.service_date - (res.created_at AT TIME ZONE ${timeZone})::date)`;
  return sql`
    CASE WHEN ${days} <= 0 THEN 'same_day' WHEN ${days} <= 3 THEN 'within_3'
      WHEN ${days} <= 14 THEN 'within_14' ELSE 'over_14' END AS lead,
    CASE WHEN res.party_size <= 2 THEN 'one_or_two' WHEN res.party_size <= 4 THEN 'three_or_four'
      ELSE 'five_or_more' END AS party,
    CASE WHEN res.source IN ('store_page', 'store_site') THEN 'web' WHEN res.source = 'site_controller' THEN 'media'
      WHEN res.source IN ('ai_chat', 'ai_voice') THEN 'ai' ELSE 'phone' END AS route,
    res.payment_status NOT IN ('none', 'pending', 'failed') AS "isSecured"`;
};

/**
 * #2194 無断・取消の見込みに使う «来店の実績»。
 *
 * 【設計】予約の表をその場で数える（別に集めておくと、押し間違いの取り消しのたびにずれる）。
 * 飛び込みは必ず来ているので数えない。前の台帳から移した予約は、いつ受けたかが分からないので数えない。
 * 店・提携サイトの都合の取消は客の行動ではないので、分母にも入れない。
 */
@Injectable()
export class AttendanceService {
  private readonly records = new Map<
    string,
    { untilMs: number; value: Promise<readonly AttendanceRecord[]> }
  >();

  constructor(private readonly transaction: BusinessTransaction) {}

  async outlook(store: StoreContext, date: string): Promise<AttendanceOutlook> {
    const { db } = this.transaction;
    const conditions = conditionsOf(store.timezone);
    const [records, upcoming] = await Promise.all([
      this.recordsOf(store),
      db.$queryRaw<
        (AttendanceConditions & {
          id: string;
          guest: AttendanceOutlook['items'][number]['guest'];
        })[]
      >`
        SELECT res.id, ${conditions},
          CASE WHEN g.id IS NULL THEN NULL ELSE json_build_object(
            'visitCount', g.visit_count + g.imported_visit_count,
            'noShowCount', g.no_show_count, 'cancelCount', g.cancel_count) END AS guest
        FROM booking.reservations res
        LEFT JOIN booking.guests linked ON linked.id = res.guest_id
        LEFT JOIN booking.guests g ON g.id = COALESCE(linked.merged_into_id, linked.id)
        WHERE res.store_id = ${store.storeId}::uuid AND res.service_date = ${date}::text::date
          AND res.status IN ('requested', 'confirmed') AND res.source <> 'walk_in'
        ORDER BY res.start_at, res.id`,
    ]);
    const canSeeGuest = store.permissions.has('guest:read');
    return {
      historyDays: HISTORY_DAYS,
      items: upcoming.map(({ id, guest, ...wanted }) => ({
        reservationId: id,
        guest: canSeeGuest ? guest : null,
        basis: attendanceBasis(records, wanted),
      })),
    };
  }

  private recordsOf(store: StoreContext): Promise<readonly AttendanceRecord[]> {
    const nowMs = Date.now();
    const kept = this.records.get(store.storeId);
    if (kept && nowMs < kept.untilMs) return kept.value;
    if (this.records.size >= KEPT_STORES) this.records.clear();
    const value = this.countRecords(store);
    this.records.set(store.storeId, { untilMs: nowMs + KEPT_MS, value });
    value.catch(() => this.records.delete(store.storeId));
    return value;
  }

  private countRecords(store: StoreContext): Promise<AttendanceRecord[]> {
    const conditions = conditionsOf(store.timezone);
    return this.transaction.db.$queryRaw<AttendanceRecord[]>`
      SELECT ${conditions}, count(*)::int AS total,
        (count(*) FILTER (WHERE res.status = 'no_show'))::int AS "noShow",
        (count(*) FILTER (WHERE res.status = 'cancelled'))::int AS cancelled
      FROM booking.reservations res
      WHERE res.store_id = ${store.storeId}::uuid
        AND res.service_date >= (now() AT TIME ZONE ${store.timezone})::date - ${HISTORY_DAYS}::int
        AND res.service_date < (now() AT TIME ZONE ${store.timezone})::date
        AND res.source NOT IN ('walk_in', 'import') AND res.confirmed_at IS NOT NULL
        AND (res.status IN ('seated', 'paid', 'left', 'no_show')
          OR (res.status = 'cancelled' AND res.cancelled_by = 'guest'))
      GROUP BY 1, 2, 3, 4`;
  }
}
