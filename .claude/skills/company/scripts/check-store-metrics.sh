#!/usr/bin/env bash
# store-metrics.sql が «数えるべきものだけ» を数えることを、答えの分かっているデータで確かめる。
#
#   export PGHOST=/tmp PGPORT=55440 PGUSER=postgres
#   scripts/local-business/db.sh clone metrics_check
#   PGDATABASE=metrics_check .claude/skills/company/scripts/check-store-metrics.sh
#
# 手元の DB 専用。1 つのトランザクションで入れて数え、最後に必ず巻き戻す（行は残らない）。
# 外部キーを止め、«重なりを拒否する制約» も外して «重なった行» を作るので superuser が要る。
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
actual="$(mktemp)"
trap 'rm -f "$actual" "$actual.expected"' EXIT

psql -X -q -At -v ON_ERROR_STOP=1 -v from=2026-11-02 -v to=2026-11-08 \
	-v metrics="$here/../references/store-metrics.sql" >"$actual" <<'SQL'
BEGIN;
-- 本物のデータがある DB で流すと、数字が混ざって落ちるだけでなくロックを取る。先に止める
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM business.stores) THEN RAISE EXCEPTION '空の DB で流してください（business.stores に行があります）'; END IF;
END $$;
SET LOCAL session_replication_role = replica;
SET LOCAL timezone = 'Asia/Tokyo';
ALTER TABLE booking.reservation_tables DROP CONSTRAINT ex_booking_reservation_tables_overlap;

CREATE FUNCTION pg_temp.u(n int) RETURNS uuid LANGUAGE sql IMMUTABLE
  AS $$ SELECT ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;

-- 店: 1 = 使っている / 2 = あまり使っていない / 3 = 受付の時間が未設定 / 4 = 練習用 / 5 = 閉店
INSERT INTO business.stores (id, organization_id, restaurant_id, display_name, status, is_demo, verification_status, created_at, closed_at) VALUES
  (pg_temp.u(1), pg_temp.u(90), pg_temp.u(80), 'A', 'active', false, 'verified',   '2026-10-01', NULL),
  (pg_temp.u(2), pg_temp.u(90), NULL,          'B', 'active', false, 'unverified', '2026-11-02 12:00', NULL),
  (pg_temp.u(3), pg_temp.u(90), NULL,          'C', 'active', false, 'unverified', '2026-11-03 12:00', NULL),
  (pg_temp.u(4), pg_temp.u(90), NULL,          'D', 'active', true,  'unverified', '2026-11-03 12:00', NULL),
  (pg_temp.u(5), pg_temp.u(90), NULL,          'E', 'closed', false, 'unverified', '2026-10-01', '2026-10-31');
INSERT INTO booking.service_periods (store_id, name, days_of_week, start_minute, end_minute, last_entry_minute)
  SELECT pg_temp.u(s), '夜', d, 1020, 1380, 1320
  FROM (VALUES (1, '{1,2,3,4,5,6}'::smallint[]), (2, '{0,1,2,3,4,5,6}'), (4, '{0,1,2,3,4,5,6}'), (5, '{0,1,2,3,4,5,6}')) v(s, d);
INSERT INTO booking.calendar_overrides (store_id, service_date, kind) VALUES (pg_temp.u(1), '2026-11-07', 'closed');
INSERT INTO booking.tables (id, store_id, seat_type_id, name, max_party) VALUES
  (pg_temp.u(11), pg_temp.u(1), pg_temp.u(10), '1', 4), (pg_temp.u(12), pg_temp.u(1), pg_temp.u(10), '2', 6),
  (pg_temp.u(13), pg_temp.u(4), pg_temp.u(10), '1', 4);
INSERT INTO booking.guests (id, organization_id, name, imported_visit_count) VALUES
  (pg_temp.u(21), pg_temp.u(90), '前の台帳から来た客', 3), (pg_temp.u(22), pg_temp.u(90), '初めての客', 0), (pg_temp.u(23), pg_temp.u(90), '来なかった客', 0);

INSERT INTO booking.reservations
  (id, store_id, code, status, source, party_size, service_date, start_at, end_at, seated_at, left_at, guest_id, is_unassigned, cancelled_by, cancelled_at, created_at)
SELECT pg_temp.u(100 + n), pg_temp.u(store), n::text, status, source, party, day::date, (day || ' 18:00')::timestamptz, (day || ' 20:00')::timestamptz,
  CASE WHEN status IN ('seated', 'paid', 'left') THEN (day || ' 18:00')::timestamptz END, (day || ' ' || left_time)::timestamptz,
  CASE WHEN guest IS NOT NULL THEN pg_temp.u(guest) END, unassigned, by_whom, (day || ' 16:00')::timestamptz, created::timestamptz
FROM (VALUES
  (1,  1, 'left',      'phone',           2, '2026-11-02', '19:30', 21,        false, NULL,    '2026-11-02 10:00'),
  (2,  1, 'left',      'store_page',      4, '2026-11-03', '20:00', 22,        false, NULL,    '2026-11-02 10:00'),
  (3,  1, 'no_show',   'store_page',      2, '2026-11-03', NULL,    23,        false, NULL,    '2026-11-02 10:00'),
  (4,  1, 'seated',    'walk_in',         3, '2026-11-04', NULL,    NULL::int, true,  NULL,    '2026-11-04 18:00'),
  (5,  1, 'cancelled', 'ai_voice',        2, '2026-11-05', NULL,    NULL,      false, 'guest', '2026-11-03 10:00'),
  (6,  1, 'cancelled', 'store_page',      5, '2026-11-05', NULL,    NULL,      false, 'store', '2026-11-03 10:00'),
  (7,  1, 'paid',      'phone',           2, '2026-11-05', NULL,    22,        true,  NULL,    '2026-11-03 10:00'),
  (8,  1, 'confirmed', 'staff',           2, '2026-11-06', NULL,    NULL,      false, NULL,    '2026-11-05 10:00'),
  -- 移行で入れた «過去の実績» と «先の予約»
  (9,  1, 'left',      'import',          9, '2026-11-02', '20:00', NULL,      false, NULL,    '2026-11-06 10:00'),
  (10, 1, 'left',      'import',          2, '2026-11-06', '19:00', NULL,      false, NULL,    '2026-11-02 10:00'),
  (11, 1, 'deleted',   'site_controller', 7, '2026-11-06', NULL,    NULL,      true,  NULL,    '2026-11-02 10:00'),
  (12, 4, 'left',      'phone',           8, '2026-11-03', '20:00', NULL,      true,  NULL,    '2026-11-02 10:00'),
  -- 卓を登録していない店。席が無いことを事故に数えない
  (13, 2, 'left',      'phone',           2, '2026-11-05', '19:00', NULL,      true,  NULL,    '2026-11-04 10:00')
) v(n, store, status, source, party, day, left_time, guest, unassigned, by_whom, created);

-- 事故は真ん中の 2 行の 1 組だけ。店が分かって重ねた行（allow_overlap）は、id の前後どちらに来ても数えない
INSERT INTO booking.reservation_tables (id, reservation_id, store_id, table_id, start_at, end_at, allow_overlap) VALUES
  (pg_temp.u(41), pg_temp.u(103), pg_temp.u(1), pg_temp.u(11), '2026-11-02 18:00', '2026-11-02 20:00', true),
  (pg_temp.u(42), pg_temp.u(101), pg_temp.u(1), pg_temp.u(11), '2026-11-02 18:00', '2026-11-02 20:00', false),
  (pg_temp.u(43), pg_temp.u(102), pg_temp.u(1), pg_temp.u(11), '2026-11-02 19:00', '2026-11-02 21:00', false),
  (pg_temp.u(44), pg_temp.u(104), pg_temp.u(1), pg_temp.u(11), '2026-11-02 19:00', '2026-11-02 21:00', true);

INSERT INTO booking.reservation_events (reservation_id, store_id, kind, actor_kind, changes, occurred_at)
SELECT pg_temp.u(100 + r), pg_temp.u(store), 'x', actor, changes::jsonb, at::timestamptz
FROM (VALUES
  (1, 1, 'staff',    '{}',                     '2026-11-02 18:00'),
  (2, 1, 'staff',    '{"party_size": [3, 4]}', '2026-11-03 12:00'),
  (7, 1, 'member',   '{}',                     '2026-11-05 18:00'),
  -- 夜中の 1 時半は前の営業日（11-06）。暦の日で数えると、休みの 11-07 に落ちて «使っていない» になる
  (8, 1, 'staff',    '{}',                     '2026-11-07 01:30'),
  (13, 2, 'staff',   '{}',                     '2026-11-02 18:00'),
  (13, 2, 'staff',   '{}',                     '2026-11-03 18:00'),
  (13, 2, 'staff',   '{}',                     '2026-11-04 18:00')
) v(r, store, actor, changes, at)
UNION ALL
SELECT pg_temp.u(113), pg_temp.u(2), 'x', 'voice_ai', '{}', d + interval '18 hours'
FROM generate_series('2026-11-02'::timestamptz, '2026-11-08', interval '1 day') d;

INSERT INTO booking.channel_connections (id, store_id, kind, adapter, mode) VALUES
  (pg_temp.u(31), pg_temp.u(1), 'site_controller', 'x', 'live'), (pg_temp.u(32), pg_temp.u(1), 'pos', 'x', 'mock');
INSERT INTO booking.inbound_events (connection_id, event_id, topic, payload, status, received_at)
SELECT pg_temp.u(c), e, 'x', '{}', st, '2026-11-03 12:00'
FROM (VALUES (31, 'a', 'failed'), (31, 'b', 'processed'), (32, 'c', 'failed')) v(c, e, st);
INSERT INTO booking.outbox (store_id, connection_id, topic, status, created_at) VALUES
  (pg_temp.u(1), pg_temp.u(31), 'x', 'failed', '2026-11-03'), (pg_temp.u(1), NULL, 'x', 'failed', '2026-11-03'),
  (pg_temp.u(1), pg_temp.u(32), 'x', 'failed', '2026-11-03');
INSERT INTO booking.messages (store_id, reservation_id, kind, channel, status, cost_milli, cost_currency, sent_at, created_at) VALUES
  (pg_temp.u(1), pg_temp.u(101), 'confirmed', 'email', 'bounced', NULL, NULL,  NULL,         '2026-11-02 10:00'),
  (pg_temp.u(1), pg_temp.u(101), 'confirmed', 'sms',   'sent',    8000, 'JPY', '2026-11-02', '2026-11-02 10:05'),
  (pg_temp.u(1), pg_temp.u(102), 'changed',   'email', 'failed',  1500, 'JPY', '2026-11-03', '2026-11-03 10:00'),
  (pg_temp.u(1), pg_temp.u(102), 'changed',   'sms',   'failed',  NULL, NULL,  NULL,         '2026-11-03 10:05'),
  -- 通貨の違う費用は足さない
  (pg_temp.u(1), pg_temp.u(101), 'confirmed', 'sms',   'sent',    7000, 'USD', '2026-11-02', '2026-11-02 10:06');

INSERT INTO payments.payments (store_id, purpose, ref_id, provider, is_live, status, amount_minor, captured_minor, refunded_minor, provider_fee_minor, idempotency_key, created_at)
SELECT pg_temp.u(1), purpose, pg_temp.u(ref), 'stripe', live, 'succeeded', 1000, 1000, refunded, fee, k, '2026-11-04'
FROM (VALUES
  ('reservation_prepay', 101, true,  0,    NULL::int, 'a'), ('reservation_prepay', 101, true,  0,    NULL, 'b'),
  ('reservation_prepay', 102, true,  0,    NULL,      'c'), ('reservation_prepay', 102, true,  1000, NULL, 'd'),
  ('reservation_prepay', 103, false, 0,    NULL,      'e'), ('reservation_prepay', 103, false, 0,    NULL, 'f'),
  ('invoice',            71,  true,  0,    36,        'g')
) v(purpose, ref, live, refunded, fee, k);
INSERT INTO payments.invoices (id, organization_id, period_start, period_end, status, subtotal_minor, total_minor) VALUES
  (pg_temp.u(71), pg_temp.u(90), '2026-11-02', '2026-12-02', 'paid', 800, 800), (pg_temp.u(72), pg_temp.u(91), '2026-11-02', '2026-12-02', 'draft', 500, 500);
INSERT INTO payments.invoice_lines (invoice_id, store_id, item, name, amount_minor) VALUES
  (pg_temp.u(71), pg_temp.u(1), 'a', 'a', 1000), (pg_temp.u(71), pg_temp.u(1), 'b', 'b', -200), (pg_temp.u(72), pg_temp.u(1), 'a', 'a', 500);
INSERT INTO payments.subscriptions (organization_id, store_id, plan_version_id, status, started_at) VALUES
  (pg_temp.u(90), pg_temp.u(1), pg_temp.u(70), 'active', '2026-10-01'), (pg_temp.u(90), pg_temp.u(2), pg_temp.u(70), 'trialing', '2026-11-02');
INSERT INTO ads.campaigns (id, store_id, restaurant_id, rule_version_id, title, status, budget_minor, charge_minor, starts_at, ends_at, created_by) VALUES
  (pg_temp.u(61), pg_temp.u(1), pg_temp.u(80), pg_temp.u(60), 'x', 'settled', 10000, 10000, '2026-10-01', '2026-10-31', pg_temp.u(99));
INSERT INTO ads.settlements (campaign_id, pool_minor, distributed_minor, refund_minor, snapshot, confirmed_at) VALUES
  (pg_temp.u(61), 7000, 5000, 2000, '{}', '2026-11-05');
INSERT INTO ads.outcome_events (kind, restaurant_id, dish_media_id, actor_user_id, source, dedupe_key, occurred_at, invalid_reason) VALUES
  ('map_open', pg_temp.u(80), pg_temp.u(81), pg_temp.u(82), 'x', 'a', '2026-11-03', NULL), ('map_open', pg_temp.u(80), pg_temp.u(81), pg_temp.u(82), 'x', 'b', '2026-11-04', NULL),
  ('map_open', pg_temp.u(80), pg_temp.u(81), pg_temp.u(83), 'x', 'c', '2026-11-04', 'self'), ('visit', pg_temp.u(80), pg_temp.u(81), pg_temp.u(82), 'x', 'd', '2026-11-05', NULL),
  ('map_open', pg_temp.u(80), NULL, pg_temp.u(83), 'x', 'e', '2026-11-05', NULL);

INSERT INTO booking.declined_requests (store_id, service_date, party_size, source, reason, recovered_reservation_id) VALUES
  (pg_temp.u(1), '2026-11-06', 2, 'store_page', 'full', pg_temp.u(108)), (pg_temp.u(1), '2026-11-06', 4, 'store_page', 'full', NULL),
  (pg_temp.u(1), '2026-11-07', 2, 'phone', 'closed', NULL), (pg_temp.u(4), '2026-11-06', 9, 'phone', 'full', NULL);

-- 通話: 正しく取れた / 店が人数を直した / 途中で切れた / 営業時間の質問 / «おかしかった» / 画面での試し / 模擬の台帳
INSERT INTO voice.calls (id, store_id, channel, mode, ledger, outcome, reservation_id, rating, started_at, ended_at)
SELECT pg_temp.u(200 + n), pg_temp.u(1), ch, 'live', ledger, outcome, CASE WHEN r IS NOT NULL THEN pg_temp.u(r) END, rating, '2026-11-03 11:00', '2026-11-03 11:03'
FROM (VALUES
  (1, 'phone', 'real', 'booked', 101, NULL), (2, 'phone', 'real', 'booked', 102, NULL), (3, 'phone', 'real', 'abandoned', NULL, NULL),
  (4, 'phone', 'real', 'info', NULL, NULL), (5, 'phone', 'real', 'booked', 107, 'bad'), (6, 'browser', 'real', 'booked', NULL, NULL),
  (7, 'phone', 'mock', 'booked', NULL, NULL)
) v(n, ch, ledger, outcome, r, rating);
INSERT INTO voice.tool_calls (call_id, seq, name, is_ok)
SELECT pg_temp.u(200 + n), 1, name, true
FROM (VALUES (1, 'confirm_booking'), (2, 'confirm_booking'), (3, 'check_availability'), (4, 'get_store_info'), (5, 'confirm_booking'), (6, 'confirm_booking'), (7, 'confirm_booking')) v(n, name);

\i :metrics
ROLLBACK;
SQL

cat >"$actual.expected" <<'EXPECTED'
## M1 店の事故
overlap|1
no_table_at_start|1
inbound_failed|1
outbound_failed|2
guest_not_notified|1
double_charge|1
## M2 有効な店（to までの 7 日間）
1|2|1
## M3 立ち上がり（from〜to に登録した店）
2|1|3.3
## M4 入った予約（受けた日・入口別）
ai_voice|0|1|0
phone|3|0|6
staff|1|0|2
store_page|2|1|6
## M5 電話の正答
4|1|1|1|1
## M6 1 店あたりの粗利のもと（税抜・最小通貨単位。電話の費用は含まない）
800|3000|9.5|36|1
## S1〜S3 来店・無断・取消（営業日）
6|15|1|1|6|1|1|7|1
## S4 断った予約と取り戻し（希望された営業日・理由別）
closed|1|2|0
full|2|6|1
## S5 席の稼働（席 × 分）
1380|18000
## S6 新規とリピート（同じ事業者の店を通して数える）
1|2|3
## S7 投稿から起きたこと
map_open|2|1
visit|1|1
EXPECTED

if diff -u "$actual.expected" "$actual"; then
	echo "check-store-metrics: OK"
else
	echo "check-store-metrics: 数え方が変わっています（- が期待、+ が実際）" >&2
	exit 1
fi
