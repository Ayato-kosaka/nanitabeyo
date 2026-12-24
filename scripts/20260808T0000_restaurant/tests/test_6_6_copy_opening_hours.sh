#!/usr/bin/env bash
# =============================================================================
# #2194 営業時間を写すとき、写してよい行だけが動くことを本物の PostgreSQL で見る
# =============================================================================
#
# 写す元と写す先を別の DB にする（店の内部 ID は両側で必ず違う）。
# 表は migration から作った雛形を複製する。サーバーは scripts/local-business/db.sh と同じ。
#
#   PYTHON=<psycopg2 と google-cloud-* が入った python3> \
#     bash scripts/20260808T0000_restaurant/tests/test_6_6_copy_opening_hours.sh
# =============================================================================
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
DB_SH="$REPO_ROOT/scripts/local-business/db.sh"
SCRIPT="$REPO_ROOT/scripts/20260808T0000_restaurant/6_6_copy_opening_hours.py"
PYTHON="${PYTHON:-python3}"
export PGHOST="${PGHOST:-/tmp}" PGPORT="${PGPORT:-55440}" PGUSER="${PGUSER:-postgres}"
SRC="hours_copy_src_$$"
DST="hours_copy_dst_$$"
WORK="$(mktemp -d)"

cleanup() {
  "$DB_SH" drop "$SRC" >/dev/null 2>&1 || true
  "$DB_SH" drop "$DST" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

fail() { echo "❌ $*" >&2; exit 1; }
sql() { psql -X -q -v ON_ERROR_STOP=1 -d "$1" -tA -c "SET search_path = dev" -c "$2"; }
run() { DATABASE_URL="dbname=$1 host=$PGHOST port=$PGPORT user=$PGUSER" "$PYTHON" "$SCRIPT" "${@:2}"; }
expect() { [ "$2" = "$3" ] || fail "$1: 期待 [$3] / 実際 [$2]"; echo "✅ $1"; }
rows_of() {
  sql "$DST" "SELECT string_agg(concat_ws(' ', h.day_of_week, h.opens_at, h.closes_at, h.crosses_midnight), ', '
                                ORDER BY h.day_of_week, h.opens_at)
              FROM restaurant_opening_hours h JOIN restaurants r ON r.id = h.restaurant_id
              WHERE r.google_place_id = '$1' AND h.source = '$2'"
}
everything() {
  sql "$DST" "SELECT md5(string_agg(h::text, ',' ORDER BY h::text)) FROM restaurant_opening_hours h"
}

"$DB_SH" clone "$SRC" >/dev/null
"$DB_SH" clone "$DST" >/dev/null

restaurants() {
  sql "$1" "INSERT INTO restaurants (google_place_id, name, name_language_code, latitude, longitude)
            SELECT p, p, 'ja', 35.6, 139.7
            FROM unnest(ARRAY[$2]) p"
}
hours() {
  sql "$1" "INSERT INTO restaurant_opening_hours
              (restaurant_id, source, day_of_week, opens_at, closes_at, crosses_midnight, fetched_at, source_url)
            SELECT r.id, v.source, v.dow, v.o::time, v.c::time, v.c::time <= v.o::time, v.f::timestamptz, v.url
            FROM (VALUES $2) v(place, source, dow, o, c, f, url)
            JOIN restaurants r ON r.google_place_id = v.place"
}

restaurants "$SRC" "'new','change','stale','people','only_src'"
restaurants "$DST" "'people','stale','change','new','only_dst'"
hours "$SRC" "
  ('new','osm',1,'18:00','02:00','2026-08-23Z',NULL),
  ('new','osm',5,'00:00','24:00','2026-08-23Z',NULL),
  ('new','official_site',1,'11:30','14:00','2026-10-04Z','https://example.com/?a=1,2'),
  ('change','osm',1,'10:00','20:00','2026-08-23Z',NULL),
  ('stale','osm',1,'10:00','20:00','2026-08-23Z',NULL),
  ('people','osm',2,'09:00','17:00','2026-08-23Z',NULL),
  ('people','owner',2,'01:00','02:00','2026-08-23Z',NULL),
  ('people','user',2,'03:00','04:00','2026-08-23Z',NULL),
  ('only_src','osm',3,'09:00','17:00','2026-08-23Z',NULL)"
hours "$DST" "
  ('change','osm',1,'10:00','21:00','2026-07-01Z',NULL),
  ('change','osm',2,'10:00','21:00','2026-07-01Z',NULL),
  ('stale','osm',1,'08:00','12:00','2026-12-01Z',NULL),
  ('people','owner',2,'12:00','22:00','2026-07-01Z',NULL),
  ('only_dst','osm',6,'10:00','21:00','2026-07-01Z',NULL)"

CSV="$WORK/hours.csv"
run "$SRC" export --schema dev --file "$CSV" >/dev/null
expect "書き出すのは osm と official_site だけ" "$(cut -d, -f2 "$CSV" | sort -u | paste -sd' ')" "official_site osm source"
expect "店の内部 ID を書き出さない" \
  "$(sql "$SRC" "SELECT id FROM restaurants" | grep -cFf - "$CSV" || true)" "0"

before="$(everything)"
if run "$DST" import --schema public --file "$CSV" >/dev/null 2>&1; then fail "--allow-public なしで public へ進んだ"; fi
preview="$(run "$DST" import --schema dev --file "$CSV")"
grep -q "| osm | 新しく入る | 2 | 3 | 0 |" <<<"$preview" || fail "当たる店の数が違う: $preview"
grep -q "| osm | 写す先に店が無い（飛ばす） | 1 |" <<<"$preview" || fail "店が無い数が違う: $preview"
expect "--apply が無ければ 1 行も変わらない" "$(everything)" "$before"

run "$DST" import --schema dev --file "$CSV" --apply >/dev/null
expect "深夜営業と 24 時間営業がそのまま入る" "$(rows_of new osm)" "1 18:00:00 02:00:00 t, 5 00:00:00 24:00:00 f"
expect "公式サイトの取得元が残る" \
  "$(sql "$DST" "SELECT source_url FROM restaurant_opening_hours WHERE source = 'official_site'")" "https://example.com/?a=1,2"
expect "無くなったコマは残らない" "$(rows_of change osm)" "1 10:00:00 20:00:00 f"
expect "写す先の方が新しい店は巻き戻さない" "$(rows_of stale osm)" "1 08:00:00 12:00:00 f"
expect "店が入れた時間は変わらない" "$(rows_of people owner)" "2 12:00:00 22:00:00 f"
expect "開発の利用者の行は入らない" "$(rows_of people user)" ""
expect "CSV に無い店は消さない" "$(rows_of only_dst osm)" "6 10:00:00 21:00:00 f"

after="$(everything)"
again="$(run "$DST" import --schema dev --file "$CSV" --apply)"
grep -q "消した行 0 / 入れた行 0" <<<"$again" || fail "2 回目に書いた: $again"
expect "2 回流しても同じ" "$(everything)" "$after"

printf '%s\n' "$(head -1 "$CSV")" "change,osm,1,10:00,20:00,2026-12-24Z," "change,osm,9,10:00,20:00,2026-12-24Z," >"$WORK/broken.csv"
if run "$DST" import --schema dev --file "$WORK/broken.csv" --apply >/dev/null 2>&1; then fail "壊れた行を受け付けた"; fi
expect "1 行でも壊れていたら何も変えない" "$(everything)" "$after"

run "$DST" import --schema dev --file "$CSV" --apply --overwrite-newer >/dev/null
expect "控えから戻すときは新しい行も置き換えられる" "$(rows_of stale osm)" "1 10:00:00 20:00:00 f"
