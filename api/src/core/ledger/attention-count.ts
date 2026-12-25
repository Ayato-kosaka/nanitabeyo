import { INBOX_NOTICE_KINDS } from '@shared/domain/ledger/types';
import { Prisma } from '../../../../shared/prisma/client';

const { sql } = Prisma;

/**
 * 店舗ごとの «要対応» の件数。店舗を開く前の画面（店舗の一覧・切り替え）に出す。
 *
 * 【設計】店舗を開いた後の画面は、端末の台帳から同じ件数を計算する（app-business の attentionOf）。
 * 1 組の予約は 1 件と数え、未対応の項目と、本日の承認待ち・未配席・未到着を合わせる。
 * 卓が使用中かどうかは時刻ごとに変わり、台帳を開いてから判定するため、ここでは数えない。
 */
export const attentionCount = (storeId: Prisma.Sql): Prisma.Sql => sql`(
  SELECT count(*)::int FROM (
    SELECT COALESCE(item.reservation_id, item.id) FROM booking.inbox_items item
    WHERE item.store_id = ${storeId} AND item.status = 'open' AND item.kind <> ALL(${[...INBOX_NOTICE_KINDS]})
    UNION
    SELECT one.id FROM business.stores shop
    LEFT JOIN booking.store_settings cfg ON cfg.store_id = shop.id
    JOIN booking.reservations one ON one.store_id = shop.id AND one.service_date =
      ((now() AT TIME ZONE shop.timezone) - make_interval(hours => COALESCE(cfg.day_end_hour, 29) - 24))::date
    WHERE shop.id = ${storeId} AND (one.status = 'requested'
      OR (one.is_unassigned AND one.status IN ('hold', 'confirmed'))
      OR (one.status = 'confirmed' AND one.arrived_at IS NULL AND one.start_at + make_interval(mins =>
        COALESCE(one.late_minutes, 0) + COALESCE(cfg.late_alert_minutes, 15)) <= now()))
  ) due)`;
