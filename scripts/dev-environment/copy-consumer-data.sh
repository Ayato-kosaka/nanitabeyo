#!/usr/bin/env bash
# #2194 一般向けアプリの検索が動くだけのデータ（料理カテゴリ・店舗・投稿）を、前の開発用スキーマから複製する。
#
#   SOURCE_DATABASE_URL=… TARGET_DATABASE_URL=… scripts/dev-environment/copy-consumer-data.sh [--check]
#
#   --check   書き込まずに、件数と容量の見積もりだけを出す
#
# | 環境変数 | 既定 | 意味 |
# | --- | --- | --- |
# | SOURCE_DATABASE_URL | — | 複製元。読み取り専用で接続する |
# | SOURCE_SCHEMA / TARGET_SCHEMA | dev / public | スキーマの名前 |
# | TARGET_DATABASE_URL | — | 複製先。target.sh の照合を通らなければ停止する |
# | MAX_STORES / PER_AREA | 40000 / 4000 | 店舗数の上限 / 1 地域あたりの上限 |
# | MAX_DB_MB | 350 | 複製後の DB 容量の上限。超える見込みなら、書き込む前に停止する |
#
# 再実行できる。既にある行は残し、不足している行だけを追加する。
#
# 【設計】
# - 複製する表を列挙する（除外する表の列挙にしない）。表が増えても、個人の記録が意図せず複製されない。
#   利用者・いいね・閲覧・通知・端末・行動ログ・認証の利用者は、いずれも複製しない。
# - 投稿とレビューは、取り込んだものだけを複製する。利用者が書いたものは対象外とする。
#   取り込んだレビューの投稿者の名前とアイコン、作成者の列も除く。
# - 店舗は全件で約 62 万件・2.4GB あり、開発用の DB（上限 500MB）に入らない。動作確認に使う地域の店舗を
#   優先し、残りはレビューの多い店舗から選ぶ。
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
: "${SOURCE_DATABASE_URL:?}" "${TARGET_DATABASE_URL:?}"
FROM="${SOURCE_SCHEMA:-dev}" TO="${TARGET_SCHEMA:-public}"
MAX_STORES="${MAX_STORES:-40000}" PER_AREA="${PER_AREA:-4000}" MAX_DB_MB="${MAX_DB_MB:-350}"
CHECK_ONLY=false
[ "${1:-}" = "--check" ] && CHECK_ONLY=true
for value in "$MAX_STORES" "$PER_AREA" "$MAX_DB_MB"; do [[ "$value" =~ ^[0-9]+$ ]] || { echo "上限は数字で指定してください" >&2; exit 1; }; done
for value in "$FROM" "$TO"; do [[ "$value" =~ ^[a-z_]+$ ]] || { echo "スキーマの名前が不正です" >&2; exit 1; }; done

bash "$HERE/target.sh" "$TARGET_DATABASE_URL"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# どちらも SQL を標準入力から読む。複製元は、書き込みを拒否する設定にしてから実行する
source_sql() { { echo "SET default_transaction_read_only = on;"; cat; } | psql "$SOURCE_DATABASE_URL" -X -q -At -v ON_ERROR_STOP=1; }
target_sql() { psql "$TARGET_DATABASE_URL" -X -q -At -v ON_ERROR_STOP=1; }

# ---------------------------------------------------------------- 複製する店舗を選ぶ
# 1 番目から 10 番目まで。e2e と画面の確認で使う場所（東京駅・渋谷）を先頭に置く
source_sql >"$WORK/stores" <<SQL
WITH area (rank, lat, lng) AS (VALUES
    (1, 35.6812, 139.7671), (2, 35.6581, 139.6975), (3, 35.6909, 139.7003), (4, 35.7295, 139.7109), (5, 34.7025, 135.4959),
    (6, 34.6646, 135.5010), (7, 35.0036, 135.7681), (8, 35.1709, 136.8815), (9, 33.5902, 130.3989), (10, 43.0687, 141.3508)),
near AS (
  SELECT id, rank, row_number() OVER (PARTITION BY rank ORDER BY distance, id) AS place FROM (
    SELECT DISTINCT ON (r.id) r.id, a.rank,
           ((r.latitude - a.lat) * 111.0) ^ 2 + ((r.longitude - a.lng) * 111.0 * cos(radians(a.lat))) ^ 2 AS distance
    FROM $FROM.restaurants r JOIN area a ON abs(r.latitude - a.lat) < 0.03 AND abs(r.longitude - a.lng) < 0.04
    ORDER BY r.id, 3) nearest),
reviewed AS (
  SELECT d.restaurant_id AS id, count(*) AS reviews FROM $FROM.dish_reviews v JOIN $FROM.dishes d ON d.id = v.dish_id
  WHERE v.user_id IS NULL AND v.deleted_at IS NULL GROUP BY 1)
SELECT id FROM (
  SELECT id, 0 AS turn, place AS position FROM near WHERE place <= $PER_AREA
  UNION ALL
  SELECT id, 1, row_number() OVER (ORDER BY reviews DESC, id) FROM reviewed
  WHERE id NOT IN (SELECT id FROM near WHERE place <= $PER_AREA)) picked
ORDER BY turn, position, id LIMIT $MAX_STORES;
SQL
echo "対象の店舗: $(wc -l <"$WORK/stores") 件"
[ -s "$WORK/stores" ] || { echo "::error::対象の店舗が 1 件もありません" >&2; exit 1; }
{ printf '{'; paste -sd, "$WORK/stores" | tr -d '\n'; printf '}'; } >"$WORK/ids"

# ---------------------------------------------------------------- 対象の表と行（親の表が先）
MINE="restaurant_id = ANY (:'ids'::uuid[])"
DISHES="dish_id IN (SELECT id FROM $FROM.dishes WHERE $MINE)"
MEDIA="SELECT id FROM $FROM.dish_media WHERE $DISHES AND user_id IS NULL AND deleted_at IS NULL"
TABLES=(
  "dish_categories|true"
  "dish_category_features|true"
  "dish_category_localized_text|true"
  "dish_category_variants|true"
  "restaurants|id = ANY (:'ids'::uuid[])"
  "restaurant_links|$MINE AND hidden_at IS NULL"
  "restaurant_opening_hours|$MINE"
  "restaurant_hours_exceptions|$MINE"
  "dishes|$MINE"
  "dish_media|id IN ($MEDIA)"
  "dish_media_external_embeddings|dish_media_id IN ($MEDIA)"
  "dish_media_analysis_results|dish_media_id IN ($MEDIA)"
  "dish_reviews|$DISHES AND user_id IS NULL AND deleted_at IS NULL"
)
PERSONAL="'user_id','imported_user_name','imported_user_avatar','created_by','updated_by'"

columns_of() { # <スキーマ> <表>
  echo "SELECT column_name FROM information_schema.columns WHERE table_schema = '$1' AND table_name = '$2'
        AND is_generated = 'NEVER' AND column_name NOT IN ($PERSONAL) ORDER BY 1"
}

declare -A COLUMNS ROWS
total=0
printf '%-34s %10s %10s\n' "表" "件数" "見込み MB"
for entry in "${TABLES[@]}"; do
  table="${entry%%|*}" where="${entry#*|}"
  columns_of "$FROM" "$table" | source_sql | LC_ALL=C sort >"$WORK/from"
  columns_of "$TO" "$table" | target_sql | LC_ALL=C sort >"$WORK/to"
  # 複製元は店舗の列を追加する前の構成であり、非表示の列が無い
  grep -qx hidden_at "$WORK/from" || where="${where/ AND hidden_at IS NULL/}"
  COLUMNS[$table]="$(LC_ALL=C comm -12 "$WORK/from" "$WORK/to" | paste -sd, -)"
  if [ -z "${COLUMNS[$table]}" ]; then
    printf '%-34s %10s\n' "$table" "表が無い"
    continue
  fi
  source_sql >"$WORK/$table" <<SQL
\\set ids \`cat $WORK/ids\`
COPY (SELECT ${COLUMNS[$table]} FROM $FROM.$table WHERE $where) TO STDOUT;
SQL
  ROWS[$table]="$(wc -l <"$WORK/$table")"
  # 1 行あたりの大きさは、索引も含めて元の表で実測する
  bytes="$(source_sql <<<"SELECT ceil(pg_total_relation_size('$FROM.$table') / greatest(count(*), 1)::numeric * ${ROWS[$table]}) FROM $FROM.$table")"
  # 複製済みの分は、複製先の容量に既に含まれている
  held="$(target_sql <<<"SELECT pg_total_relation_size('$TO.$table')")"
  [ "$bytes" -le "$held" ] || total=$((total + bytes - held))
  printf '%-34s %10s %10s\n' "$table" "${ROWS[$table]}" "$((bytes / 1048576))"
done

now="$(target_sql <<<'SELECT pg_database_size(current_database())')"
expected=$(((now + total) / 1048576))
echo "複製先の DB: 現在 $((now / 1048576)) MB → 複製後の見込み $expected MB（上限 $MAX_DB_MB MB）"
if [ "$expected" -gt "$MAX_DB_MB" ]; then
  echo "::error::上限を超える見込みです。MAX_STORES か PER_AREA を小さくして再実行してください。書き込みは行っていません。" >&2
  exit 1
fi
if $CHECK_ONLY; then exit 0; fi

# ---------------------------------------------------------------- 複製して、件数を照合する
failed=0
for entry in "${TABLES[@]}"; do
  table="${entry%%|*}"
  [ -n "${COLUMNS[$table]}" ] || continue
  key="$(target_sql <<<"SELECT string_agg(format('t.%1\$I = i.%1\$I', a.attname), ' AND ') FROM pg_index x
    JOIN pg_attribute a ON a.attrelid = x.indrelid AND a.attnum = ANY (x.indkey) WHERE x.indrelid = '$TO.$table'::regclass AND x.indisprimary")"
  found="$(target_sql <<SQL
SET search_path TO $TO, extensions;
BEGIN;
CREATE TEMP TABLE incoming (LIKE $TO.$table INCLUDING DEFAULTS) ON COMMIT DROP;
\\copy incoming (${COLUMNS[$table]}) FROM '$WORK/$table'
INSERT INTO $TO.$table (${COLUMNS[$table]}) SELECT ${COLUMNS[$table]} FROM incoming ON CONFLICT DO NOTHING;
SELECT count(*) FROM incoming i WHERE EXISTS (SELECT 1 FROM $TO.$table t WHERE $key);
COMMIT;
SQL
)"
  if [ "$found" = "${ROWS[$table]}" ]; then
    printf '✅ %-34s %s 件\n' "$table" "$found"
  else
    printf '❌ %-34s 複製元 %s 件・複製先 %s 件\n' "$table" "${ROWS[$table]}" "$found"
    failed=1
  fi
done
target_sql <<<"ANALYZE"
echo "複製後の DB: $(target_sql <<<'SELECT pg_size_pretty(pg_database_size(current_database()))')"
[ "$failed" = 0 ] || { echo "::error::件数の一致しない表があります" >&2; exit 1; }
