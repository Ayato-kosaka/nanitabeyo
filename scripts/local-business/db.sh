#!/usr/bin/env bash
# #2194 店向けの開発とテストが使う、手元の DB を作る。
#
#   scripts/local-business/db.sh template        雛形の DB を作り、名前を出す（migration が同じなら何もしない）
#   scripts/local-business/db.sh clone <DB 名>   雛形を複製する（同名があれば作り直す）
#   scripts/local-business/db.sh drop <DB 名>    消す
#   scripts/local-business/db.sh origin <DB 名>  どの雛形から作ったか（無ければ空）
#   scripts/local-business/db.sh analyze <DB 名> 表の件数を数え直す（大量に足したあと。API の役割には権限が無い）
#   scripts/local-business/db.sh url <DB 名>     API に渡す DATABASE_URL を出す
#   scripts/local-business/db.sh clean           いまの migration のもの以外の雛形を消す
#
# 接続先は Postgres の標準の環境変数で変える。
#   PGHOST=/tmp  PGPORT=55440  PGUSER=postgres  （PGPASSWORD は要るときだけ）
#   DB_SCHEMA=dev   既存の表を置くスキーマ（本番は public）
#   MIGRATION_DIR=… 別の時点の migration を流すとき（ER 図の差分）。省略すると infra/supabase/migrations
#
# 【設計】
# - 雛形は infra/supabase/migrations を **先頭から全部** 流して作る。search_path の決め方は
#   scripts/apply-migration.sh と同じ（本番で通らない書き方を、手元で通さない）。
# - 雛形の名前に migration の中身のハッシュを入れる。migration を直した人の雛形と、
#   まだ直していない人の雛形が同じサーバーで共存でき、作り直しでほかの人のテストを止めない。
# - 必要なもの: psql / createdb、サーバー側に btree_gist・citext・pg_trgm・pgcrypto（postgresql-contrib）。
#   postgis はあれば本物を使い、無ければ postgis-stand-in.sql の代用品で動かす。
set -euo pipefail

export PGHOST="${PGHOST:-/tmp}" PGPORT="${PGPORT:-55440}" PGUSER="${PGUSER:-postgres}"
export PGOPTIONS="${PGOPTIONS:---client-min-messages=warning}"
SCHEMA="${DB_SCHEMA:-dev}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
MIGRATIONS="${MIGRATION_DIR:-$ROOT/infra/supabase/migrations}"

[[ "$SCHEMA" =~ ^[a-z_][a-z0-9_]*$ ]] || { echo "DB_SCHEMA が不正です: $SCHEMA" >&2; exit 1; }

sql() { psql -X -q -v ON_ERROR_STOP=1 "$@"; }

template_name() {
  local hash
  hash="$( (cd "$MIGRATIONS" && cat -- *.sql; cat "$HERE"/*.sql) | sha256sum | cut -c1-12)"
  echo "nb_tpl_${SCHEMA}_${hash}"
}

exists() { [ "$(sql -d postgres -Atc "SELECT 1 FROM pg_database WHERE datname = '$1'")" = "1" ]; }

# 複製の元にできるのは «最後まで作り切った» 雛形だけ。途中で落ちた残骸と見分ける印に使う
is_ready() { [ "$(sql -d postgres -Atc "SELECT datistemplate FROM pg_database WHERE datname = '$1'")" = "t" ]; }

build_template() {
  local name="$1" work="${1}_build"
  sql -d postgres -c "DROP DATABASE IF EXISTS \"$work\" WITH (FORCE)" -c "CREATE DATABASE \"$work\" TEMPLATE template0"
  sql -d "$work" -f "$HERE/supabase-stand-in.sql" -c "CREATE SCHEMA IF NOT EXISTS $SCHEMA"
  local edit='' reason
  if ! reason="$(sql -d "$work" -c 'CREATE EXTENSION postgis WITH SCHEMA extensions' 2>&1)"; then
    echo "postgis を読み込めないため代用品で作ります: $(head -1 <<<"$reason")" >&2
    sql -d "$work" -f "$HERE/postgis-stand-in.sql"
    edit='/CREATE EXTENSION.*postgis/d; s/GEOGRAPHY(Point, *4326)/geography/I'
  fi
  for file in "$MIGRATIONS"/*.sql; do
    printf 'SET search_path TO %s, extensions;\n\\echo %s\n' "$SCHEMA" "$(basename "$file")"
    sed "$edit" "$file"
    echo
  done | sql -d "$work" >"${TMPDIR:-/tmp}/$work.log" || {
    echo "migration が途中で止まりました: $(tail -1 "${TMPDIR:-/tmp}/$work.log")" >&2
    exit 1
  }
  rm -f "${TMPDIR:-/tmp}/$work.log"
  sql -d "$work" -v schema="$SCHEMA" -f "$HERE/api-role.sql"
  # api-role.sql は、全部の表に同じ権限を付ける。書ける列と操作を限る表は、migration の権限に戻す
  for file in "$MIGRATIONS"/20261231T0200_*.sql "$MIGRATIONS"/20261231T0500_*.sql; do
    [[ -e "$file" ]] || continue # MIGRATION_DIR で、この 2 本が無い時点を指定した場合
    sql -d "$work" -c "SET search_path TO $SCHEMA, extensions" -f "$file" >/dev/null
  done
  sql -d "$work" -c "ANALYZE"
  sql -d postgres -c "ALTER DATABASE \"$work\" RENAME TO \"$name\"" \
    -c "ALTER DATABASE \"$name\" WITH IS_TEMPLATE true ALLOW_CONNECTIONS false"
}

template() {
  local name
  name="$(template_name)"
  if ! is_ready "$name"; then
    # 同時に走った 2 本目は、1 本目が作り終えるのを待ってそれを使う
    exec 8>"${TMPDIR:-/tmp}/nb-local-business-template.lock"
    flock 8
    is_ready "$name" || build_template "$name"
    flock -u 8
  fi
  echo "$name"
}

guard_name() {
  [[ "${1:-}" =~ ^[a-z][a-z0-9_]{0,62}$ ]] || { echo "DB 名は英小文字・数字・_ で指定してください: ${1:-}" >&2; exit 1; }
  case "$1" in postgres | template0 | template1 | nb_tpl_*) echo "この名前は使えません: $1" >&2; exit 1 ;; esac
}

case "${1:-}" in
  template) template ;;
  clone)
    guard_name "${2:-}"
    tpl="$(template)"
    sql -d postgres -c "DROP DATABASE IF EXISTS \"$2\" WITH (FORCE)"
    createdb -T "$tpl" "$2"
    sql -d postgres -c "COMMENT ON DATABASE \"$2\" IS '$tpl'"
    ;;
  origin)
    guard_name "${2:-}"
    sql -d postgres -Atc "SELECT shobj_description(oid, 'pg_database') FROM pg_database WHERE datname = '$2'"
    ;;
  drop)
    guard_name "${2:-}"
    sql -d postgres -c "DROP DATABASE IF EXISTS \"$2\" WITH (FORCE)"
    ;;
  analyze)
    guard_name "${2:-}"
    sql -d "$2" -c "ANALYZE"
    ;;
  clean)
    current="$(template_name)"
    for old in $(sql -d postgres -Atc "SELECT datname FROM pg_database WHERE datname LIKE 'nb\_tpl\_%' AND datname <> '$current'"); do
      sql -d postgres -c "ALTER DATABASE \"$old\" IS_TEMPLATE false" -c "DROP DATABASE \"$old\""
    done
    ;;
  url)
    guard_name "${2:-}"
    # 店舗マスター側の表は、クエリがスキーマ名を付けずに書いている。接続のたびに決める
    path="options=-csearch_path%3D$SCHEMA%2Cextensions"
    # ソケットのディレクトリは URL のホスト名に書けないので、クエリで渡す（node-postgres の書式）
    if [[ "$PGHOST" == /* ]]; then
      echo "postgresql://nb_api:nb_api@localhost:$PGPORT/$2?host=$PGHOST&sslmode=disable&$path"
    else
      echo "postgresql://nb_api:nb_api@$PGHOST:$PGPORT/$2?sslmode=disable&$path"
    fi
    ;;
  *)
    sed -n '2,21p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
