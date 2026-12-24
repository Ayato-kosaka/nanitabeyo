-- 店向けの指標の数え方。定義と読み方は store-metrics.md、正しく数えることの検査は ../scripts/check-store-metrics.sh
--
--   psql -X -v ON_ERROR_STOP=1 -v from=2027-01-01 -v to=2027-01-31 -f store-metrics.sql "$DATABASE_URL"
--
-- from / to は営業日で、両端を含む。SELECT だけなので読み取り専用の接続で流せる。
-- 氏名・電話・メール・店名は 1 つも出さない（出力をそのまま貼っても個人情報が漏れない）。
-- 練習用の店（stores.is_demo）と模擬の接続（mode = 'mock'・provider = 'mock'・ledger = 'mock'）は全部の指標から外す。

\echo '## M1 店の事故'
WITH live AS (SELECT id, timezone FROM business.stores WHERE NOT is_demo)
SELECT 'overlap' AS kind, count(*) AS n
FROM booking.reservation_tables a
JOIN booking.reservation_tables b
  ON b.table_id = a.table_id AND b.id > a.id AND b.is_blocking AND NOT b.allow_overlap
 AND tstzrange(a.start_at, a.end_at, '[)') && tstzrange(b.start_at, b.end_at, '[)')
JOIN booking.reservations r ON r.id = a.reservation_id
WHERE a.is_blocking AND NOT a.allow_overlap
  AND a.store_id IN (SELECT id FROM live) AND r.service_date BETWEEN :'from' AND :'to'
UNION ALL
SELECT 'no_table_at_start', count(*)
FROM booking.reservations r
WHERE r.store_id IN (SELECT id FROM live) AND r.service_date BETWEEN :'from' AND :'to'
  AND r.start_at <= now() AND r.is_unassigned AND r.source <> 'walk_in'
  AND r.status IN ('confirmed', 'seated', 'paid', 'left')
  AND EXISTS (SELECT 1 FROM booking.tables t WHERE t.store_id = r.store_id AND t.is_active)
UNION ALL
SELECT 'inbound_failed', count(*)
FROM booking.inbound_events e
JOIN booking.channel_connections c ON c.id = e.connection_id AND c.mode = 'live'
JOIN live s ON s.id = c.store_id
WHERE e.status = 'failed' AND (e.received_at AT TIME ZONE s.timezone)::date BETWEEN :'from' AND :'to'
UNION ALL
SELECT 'outbound_failed', count(*)
FROM booking.outbox o
JOIN live s ON s.id = o.store_id
LEFT JOIN booking.channel_connections c ON c.id = o.connection_id
WHERE o.status = 'failed' AND COALESCE(c.mode, 'live') = 'live'
  AND (o.created_at AT TIME ZONE s.timezone)::date BETWEEN :'from' AND :'to'
UNION ALL
-- 届かなかったあとに別の手段（SMS など）で届いたものは数えない
SELECT 'guest_not_notified', count(DISTINCT (m.reservation_id, m.kind))
FROM booking.messages m
JOIN live s ON s.id = m.store_id
WHERE m.status IN ('failed', 'bounced') AND m.kind IN ('confirmed', 'changed', 'cancelled', 'closure')
  AND m.reservation_id IS NOT NULL
  AND (m.created_at AT TIME ZONE s.timezone)::date BETWEEN :'from' AND :'to'
  AND NOT EXISTS (
    SELECT 1 FROM booking.messages ok
    WHERE ok.reservation_id = m.reservation_id AND ok.kind = m.kind
      AND ok.status IN ('sent', 'delivered') AND ok.created_at >= m.created_at)
UNION ALL
-- 同じ用件で 2 回以上お金が動き、まだ全額は返していないもの
SELECT 'double_charge', count(*)
FROM (
  SELECT p.purpose, p.ref_id
  FROM payments.payments p
  JOIN live s ON s.id = p.store_id
  WHERE p.is_live AND p.provider <> 'mock' AND p.status = 'succeeded' AND p.captured_minor > p.refunded_minor
    AND p.purpose IN ('reservation_prepay', 'reservation_deposit', 'cancellation_fee', 'invoice', 'ad_campaign')
    AND (p.created_at AT TIME ZONE s.timezone)::date BETWEEN :'from' AND :'to'
  GROUP BY p.purpose, p.ref_id
  HAVING count(*) > 1
) d;

\echo '## M2 有効な店（to までの 7 日間）'
WITH live AS (
  SELECT s.id, s.timezone, COALESCE(ss.day_end_hour, 29) AS day_end_hour
  FROM business.stores s
  LEFT JOIN booking.store_settings ss ON ss.store_id = s.id
  WHERE NOT s.is_demo AND s.status = 'active'
), days AS (
  SELECT l.id AS store_id, d::date AS service_date
  FROM live l
  CROSS JOIN generate_series(:'to'::date - 6, :'to'::date, interval '1 day') d
  WHERE NOT EXISTS (
      SELECT 1 FROM booking.calendar_overrides o
      WHERE o.store_id = l.id AND o.service_date = d::date AND o.kind = 'closed')
    AND (
      EXISTS (
        SELECT 1 FROM booking.service_periods p
        WHERE p.store_id = l.id AND p.is_active AND extract(dow FROM d)::smallint = ANY (p.days_of_week))
      OR EXISTS (
        SELECT 1 FROM booking.calendar_overrides o
        WHERE o.store_id = l.id AND o.service_date = d::date AND o.kind = 'special_hours'))
), used AS (
  -- 店の人が押した操作だけ。客・グルメサイト・AI・自動配席の書き込みは «店が使った» に数えない
  SELECT DISTINCT e.store_id,
    ((e.occurred_at AT TIME ZONE l.timezone) - make_interval(hours => l.day_end_hour - 24))::date AS service_date
  FROM booking.reservation_events e
  JOIN live l ON l.id = e.store_id
  WHERE e.actor_kind IN ('member', 'staff')
    AND e.occurred_at >= (:'to'::date - 7)::timestamptz AND e.occurred_at < (:'to'::date + 3)::timestamptz
), per_store AS (
  SELECT l.id, count(d.service_date) AS open_days, count(u.service_date) AS used_days
  FROM live l
  LEFT JOIN days d ON d.store_id = l.id
  LEFT JOIN used u ON u.store_id = d.store_id AND u.service_date = d.service_date
  GROUP BY l.id
)
SELECT count(*) FILTER (WHERE open_days > 0 AND used_days >= open_days * 0.8) AS active_stores,
       count(*) FILTER (WHERE open_days > 0) AS judged_stores,
       count(*) FILTER (WHERE open_days = 0) AS not_judged_stores
FROM per_store;

\echo '## M3 立ち上がり（from〜to に登録した店）'
WITH cohort AS (
  SELECT s.id, s.created_at,
    (SELECT min(r.seated_at) FROM booking.reservations r
      WHERE r.store_id = s.id AND r.status IN ('seated', 'paid', 'left')
        AND r.source NOT IN ('walk_in', 'import')) AS first_visit_at
  FROM business.stores s
  WHERE NOT s.is_demo AND (s.created_at AT TIME ZONE s.timezone)::date BETWEEN :'from' AND :'to'
)
SELECT count(*) AS registered, count(first_visit_at) AS reached,
  round((percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM first_visit_at - created_at) / 86400))::numeric, 1)
    AS median_days_of_reached
FROM cohort;

\echo '## M4 入った予約（受けた日・入口別）'
SELECT r.source,
  count(*) FILTER (WHERE r.status <> 'cancelled') AS kept,
  count(*) FILTER (WHERE r.status = 'cancelled') AS cancelled_or_declined,
  COALESCE(sum(r.party_size) FILTER (WHERE r.status <> 'cancelled'), 0) AS kept_covers
FROM booking.reservations r
JOIN business.stores s ON s.id = r.store_id AND NOT s.is_demo
WHERE r.status NOT IN ('hold', 'requested', 'deleted') AND r.source NOT IN ('walk_in', 'import')
  AND (r.created_at AT TIME ZONE s.timezone)::date BETWEEN :'from' AND :'to'
GROUP BY r.source
ORDER BY r.source;

\echo '## M5 電話の正答'
WITH target AS (
  SELECT c.id, c.outcome, c.rating, c.reservation_id, COALESCE(c.ended_at, c.started_at) AS ended_at
  FROM voice.calls c
  JOIN business.stores s ON s.id = c.store_id AND NOT s.is_demo
  WHERE c.channel = 'phone' AND c.ledger = 'real'
    AND (c.started_at AT TIME ZONE s.timezone)::date BETWEEN :'from' AND :'to'
    -- 予約の用件 = 予約の道具を 1 回でも呼んだ通話。途中で切れた・人へ回した通話も分母に残る
    AND EXISTS (
      SELECT 1 FROM voice.tool_calls t
      WHERE t.call_id = c.id AND t.name IN (
        'check_availability', 'hold_slot', 'prepare_readback', 'confirm_booking',
        'find_reservations', 'change_booking', 'cancel_booking', 'add_to_waitlist'))
), judged AS (
  SELECT t.*,
    t.outcome IN ('booked', 'requested', 'changed', 'cancelled', 'waitlisted') AS is_finished,
    EXISTS (
      SELECT 1 FROM booking.reservation_events e
      WHERE e.reservation_id = t.reservation_id AND e.actor_kind IN ('member', 'staff')
        AND e.occurred_at BETWEEN t.ended_at AND t.ended_at + interval '24 hours'
        AND e.changes ?| ARRAY['party_size', 'start_at', 'guest_name', 'guest_phone_e164', 'course_id']) AS is_fixed_by_store
  FROM target t
)
SELECT count(*) AS reservation_calls,
  count(*) FILTER (WHERE is_finished AND NOT is_fixed_by_store AND rating IS DISTINCT FROM 'bad') AS correct_calls,
  count(*) FILTER (WHERE is_finished AND is_fixed_by_store) AS fixed_by_store,
  count(*) FILTER (WHERE is_finished AND NOT is_fixed_by_store AND rating = 'bad') AS rated_bad,
  count(*) FILTER (WHERE NOT COALESCE(is_finished, false)) AS not_finished
FROM judged;

\echo '## M6 1 店あたりの粗利のもと（税抜・最小通貨単位。電話の費用は含まない）'
WITH live AS (SELECT id, timezone FROM business.stores WHERE NOT is_demo)
SELECT
  (SELECT COALESCE(sum(l.amount_minor), 0) FROM payments.invoice_lines l
    JOIN payments.invoices i ON i.id = l.invoice_id AND i.status IN ('open', 'paid') AND i.currency = 'JPY'
    JOIN live s ON s.id = l.store_id
    WHERE i.period_start BETWEEN :'from' AND :'to') AS subscription_revenue,
  (SELECT COALESCE(sum(c.budget_minor - t.distributed_minor - t.refund_minor), 0)
    FROM ads.settlements t
    JOIN ads.campaigns c ON c.id = t.campaign_id AND c.currency = 'JPY'
    JOIN live s ON s.id = c.store_id
    WHERE (t.confirmed_at AT TIME ZONE s.timezone)::date BETWEEN :'from' AND :'to') AS promotion_revenue,
  (SELECT round(COALESCE(sum(m.cost_milli), 0) / 1000, 1) FROM booking.messages m
    JOIN live s ON s.id = m.store_id
    WHERE m.cost_currency = 'JPY' AND (m.sent_at AT TIME ZONE s.timezone)::date BETWEEN :'from' AND :'to') AS message_cost,
  (SELECT COALESCE(sum(p.provider_fee_minor), 0) FROM payments.payments p
    JOIN live s ON s.id = p.store_id
    WHERE p.is_live AND p.provider <> 'mock' AND p.status = 'succeeded' AND p.currency = 'JPY'
      AND p.purpose IN ('invoice', 'ad_campaign')
      AND (p.created_at AT TIME ZONE s.timezone)::date BETWEEN :'from' AND :'to') AS provider_fee,
  (SELECT count(DISTINCT u.store_id) FROM payments.subscriptions u
    JOIN live s ON s.id = u.store_id
    WHERE u.status IN ('active', 'past_due') AND (u.started_at AT TIME ZONE s.timezone)::date <= :'to') AS paying_stores;

\echo '## S1〜S3 来店・無断・取消（営業日）'
SELECT
  count(*) FILTER (WHERE v.is_visit) AS visits,
  COALESCE(sum(v.party_size) FILTER (WHERE v.is_visit), 0) AS covers,
  count(*) FILTER (WHERE v.is_visit AND v.source = 'walk_in') AS walk_in_visits,
  count(*) FILTER (WHERE v.status = 'no_show') AS no_shows,
  count(*) FILTER (WHERE v.source <> 'walk_in' AND (v.is_visit OR v.status = 'no_show')) AS no_show_base,
  count(*) FILTER (WHERE v.status = 'cancelled' AND v.cancelled_by IN ('guest', 'media')) AS cancelled_by_guest,
  count(*) FILTER (WHERE v.status = 'cancelled' AND v.cancelled_by IN ('guest', 'media')
    AND v.cancelled_at >= v.start_at - interval '24 hours') AS cancelled_within_24h,
  count(*) FILTER (WHERE v.source <> 'walk_in' AND (v.is_visit OR v.status = 'no_show'
    OR (v.status = 'cancelled' AND v.cancelled_by IN ('guest', 'media')))) AS cancel_base,
  -- 時刻を過ぎても «予約» のまま。来たのか来なかったのか分からない分
  count(*) FILTER (WHERE v.status = 'confirmed' AND v.start_at <= now()) AS not_recorded
FROM (
  SELECT r.*, r.status IN ('seated', 'paid', 'left') AS is_visit
  FROM booking.reservations r
  JOIN business.stores s ON s.id = r.store_id AND NOT s.is_demo
  WHERE r.service_date BETWEEN :'from' AND :'to'
    -- 前の台帳から移した «過去の予約» は、こちらで受けた客ではない
    AND NOT (r.source = 'import' AND r.start_at < r.created_at)
) v;

\echo '## S4 断った予約と取り戻し（希望された営業日・理由別）'
SELECT d.reason, count(*) AS declined, sum(d.party_size) AS declined_covers,
  count(d.recovered_reservation_id) AS recovered
FROM booking.declined_requests d
JOIN business.stores s ON s.id = d.store_id AND NOT s.is_demo
WHERE d.service_date BETWEEN :'from' AND :'to'
GROUP BY d.reason
ORDER BY d.reason;

\echo '## S5 席の稼働（席 × 分）'
WITH live AS (SELECT id FROM business.stores WHERE NOT is_demo),
seats AS (
  SELECT store_id, sum(max_party) AS seats FROM booking.tables WHERE is_active GROUP BY store_id
), open_minutes AS (
  SELECT p.store_id, sum(p.end_minute - p.start_minute) AS minutes
  FROM booking.service_periods p
  CROSS JOIN generate_series(:'from'::date, :'to'::date, interval '1 day') d
  WHERE p.is_active AND extract(dow FROM d)::smallint = ANY (p.days_of_week)
    AND NOT EXISTS (
      SELECT 1 FROM booking.calendar_overrides o
      WHERE o.store_id = p.store_id AND o.service_date = d::date AND o.kind = 'closed')
  GROUP BY p.store_id
), used AS (
  SELECT r.store_id, sum(r.party_size * extract(epoch FROM COALESCE(r.left_at, r.end_at) - COALESCE(r.seated_at, r.start_at)) / 60) AS minutes
  FROM booking.reservations r
  WHERE r.status IN ('seated', 'paid', 'left') AND r.service_date BETWEEN :'from' AND :'to'
    AND NOT (r.source = 'import' AND r.start_at < r.created_at)
  GROUP BY r.store_id
)
SELECT round(sum(COALESCE(u.minutes, 0))) AS used_seat_minutes, sum(s.seats * o.minutes) AS open_seat_minutes
FROM live l
JOIN seats s ON s.store_id = l.id
JOIN open_minutes o ON o.store_id = l.id
LEFT JOIN used u ON u.store_id = l.id;

\echo '## S6 新規とリピート（同じ事業者の店を通して数える）'
SELECT
  count(*) FILTER (WHERE g.id IS NOT NULL AND NOT h.has_past) AS first_visits,
  count(*) FILTER (WHERE g.id IS NOT NULL AND h.has_past) AS repeat_visits,
  count(*) FILTER (WHERE g.id IS NULL) AS unknown_guest
FROM booking.reservations r
JOIN business.stores s ON s.id = r.store_id AND NOT s.is_demo
LEFT JOIN booking.guests g ON g.id = r.guest_id
LEFT JOIN LATERAL (
  SELECT g.imported_visit_count > 0 OR EXISTS (
    SELECT 1 FROM booking.reservations p
    WHERE p.guest_id = g.id AND p.status IN ('seated', 'paid', 'left') AND p.start_at < r.start_at) AS has_past
) h ON true
WHERE r.status IN ('seated', 'paid', 'left') AND r.service_date BETWEEN :'from' AND :'to'
  AND NOT (r.source = 'import' AND r.start_at < r.created_at);

\echo '## S7 投稿から起きたこと'
SELECT e.kind, count(*) AS n, count(DISTINCT e.actor_user_id) AS people
FROM ads.outcome_events e
JOIN business.stores s ON s.restaurant_id = e.restaurant_id AND s.verification_status = 'verified'
WHERE e.dish_media_id IS NOT NULL AND e.invalid_reason IS NULL
  AND (e.occurred_at AT TIME ZONE s.timezone)::date BETWEEN :'from' AND :'to'
GROUP BY e.kind
ORDER BY e.kind;
