import { INBOX_NOTICE_KINDS } from '@shared/domain/ledger/types';
import { OCCUPYING_STATUSES } from '@shared/domain/reservationStatus';
import { Prisma } from '../../../../shared/prisma/client';

const { sql } = Prisma;

/**
 * 店舗ごとの «要対応» の件数。店舗を開く前の画面（店舗の一覧・切り替え）に出す。
 *
 * 【設計】店舗を開いた後の画面は、端末の台帳から同じ件数を計算する（app-business の attentionOf）。条件を変えるときは両方を直す。
 * 1 組の予約は 1 件と数え、未対応の項目と、本日の承認待ち・未配席・未到着・卓が使用中を合わせる。
 * 配席を確認したあとの変更は、何件あっても 1 件と数える（shared の diffSinceReview と同じ比べ方）。
 * 本日の配席の確認は、自動配席が卓を変更する可能性のある予約（shared の isAutoMovable）が残っているときだけ数える。
 */
export const attentionCount = (storeId: Prisma.Sql): Prisma.Sql => sql`(
  WITH shop AS (
    SELECT one.id, ((now() AT TIME ZONE one.timezone) - make_interval(hours => COALESCE(cfg.day_end_hour, 29) - 24))::date AS today,
      COALESCE(cfg.late_alert_minutes, 15) AS late_minutes,
      COALESCE(cfg.auto_assign_enabled, true) AS is_auto, COALESCE(cfg.lock_minutes_before_start, 0) AS lock_minutes
    FROM business.stores one LEFT JOIN booking.store_settings cfg ON cfg.store_id = one.id
    WHERE one.id = ${storeId}
  ), rows AS (
    SELECT one.*, shop.late_minutes AS alert_minutes FROM shop
    JOIN booking.reservations one ON one.store_id = shop.id AND one.service_date = shop.today
  ), open_items AS (
    SELECT item.id, item.reservation_id, item.kind FROM booking.inbox_items item
    WHERE item.store_id = ${storeId} AND item.status = 'open' AND item.kind <> ALL(${[...INBOX_NOTICE_KINDS]})
      AND NOT (item.kind = 'freeze_confirm' AND item.payload->>'serviceDate' = (SELECT today::text FROM shop) AND NOT EXISTS (
        SELECT 1 FROM rows, shop WHERE shop.is_auto AND rows.status IN ('hold', 'requested', 'confirmed')
          AND rows.lock_kind <> 'table' AND NOT rows.is_private_hire
          AND rows.start_at > now() + make_interval(mins => shop.lock_minutes)
          AND NOT EXISTS (SELECT 1 FROM booking.service_days day
            WHERE day.store_id = shop.id AND day.service_date = shop.today AND day.state IN ('frozen', 'closed'))))
  )
  SELECT count(*)::int FROM (
    SELECT COALESCE(reservation_id, id) FROM open_items
    UNION
    SELECT id FROM rows WHERE status = 'requested'
      OR (is_unassigned AND status IN ('hold', 'confirmed'))
      OR (status = 'confirmed' AND arrived_at IS NULL
        AND start_at + make_interval(mins => COALESCE(late_minutes, 0) + alert_minutes) <= now())
      OR (status = 'confirmed' AND start_at <= now() + interval '15 minutes' AND EXISTS (
        SELECT 1 FROM booking.reservation_tables mine
        JOIN booking.tables tbl ON tbl.id = mine.table_id AND NOT tbl.is_shared
        JOIN booking.reservation_tables other ON other.table_id = mine.table_id
        JOIN rows seated ON seated.id = other.reservation_id AND seated.status IN ('seated', 'paid')
        WHERE mine.reservation_id = rows.id))
    UNION
    SELECT day.id FROM shop
    JOIN booking.service_days day ON day.store_id = shop.id AND day.service_date = shop.today
    WHERE day.reviewed_snapshot IS NOT NULL AND NOT EXISTS (SELECT 1 FROM open_items WHERE kind = 'freeze_confirm')
      AND EXISTS (
        SELECT 1 FROM (
          SELECT rows.id::text AS id, (extract(epoch FROM rows.start_at) * 1000)::bigint AS start_ms, rows.party_size,
            ARRAY(SELECT seat.table_id::text FROM booking.reservation_tables seat
              WHERE seat.reservation_id = rows.id ORDER BY 1) AS tables
          FROM rows WHERE rows.status = ANY(${[...OCCUPYING_STATUSES]})
        ) cur
        FULL JOIN jsonb_each(day.reviewed_snapshot) AS was(id, value) ON was.id = cur.id
        WHERE (was.id IS NULL OR cur.id IS NULL
          OR cur.start_ms <> (was.value->>'startMs')::bigint OR cur.party_size <> (was.value->>'partySize')::int
          OR cur.tables <> ARRAY(SELECT jsonb_array_elements_text(was.value->'tableIds') ORDER BY 1))
          AND NOT EXISTS (SELECT 1 FROM rows WHERE rows.id::text = was.id AND rows.status = 'left'))
  ) due)`;
