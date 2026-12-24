#!/usr/bin/env bash
# #2194 開発環境のデータを書き込んでよい接続先かを確かめる。異なる場合は、接続前に停止する。
#
#   scripts/dev-environment/target.sh <接続文字列>
#
# 書き込みを許可するのは次の 2 つだけである。
#   1. 手元の Postgres（localhost）
#   2. 開発用の Supabase プロジェクト。SUPABASE_PROJECT_REF と SUPABASE_PROJECT_REF_PRODUCTION の両方が
#      登録されていて、接続先が前者と一致し、後者と違うこと（判定の正は scripts/assert-db-target.sh）
#
# 【設計】2 では、接続後にもう 1 点を確認する。本番と開発が同居していた前のプロジェクトには
# スキーマ dev がある。変数の登録を取り違えても、dev があれば停止する。
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
url="${1:-}"
die() { echo "::error::$1" >&2; exit 1; }
[ -n "$url" ] || die "接続文字列が空です。"

# 接続文字列の付帯（?host=…）は、ホスト名の部分より優先される。検査した相手と違う DB へつながるので断る
query=""
[[ "$url" == *\?* ]] && query="${url#*\?}"
rest="${url#*://}"
host="${rest%%[/?]*}"
host="${host##*@}"
host="${host%:*}"
override="$(tr '&' '\n' <<<"$query" | grep -iE '^(host|hostaddr|port|service|dbname)=' || true)"

case "$host" in
  localhost | 127.0.0.1)
    if [ -n "$override" ] && ! [[ "$override" =~ ^host=/[A-Za-z0-9/_.-]*$ ]]; then
      die "接続文字列の付帯で、別の接続先を指しています。"
    fi
    echo "接続先: 手元の Postgres"
    ;;
  *)
    [ -z "$override" ] || die "接続文字列の付帯で、別の接続先を指しています。"
    DATABASE_URL="$url" bash "$HERE/../assert-db-target.sh" --environment development --schema public
    old="$(psql "$url" -X -Atc "SELECT to_regnamespace('dev') IS NOT NULL")" || die "接続先を確かめられませんでした。"
    [ "$old" = "f" ] || die "スキーマ dev がある DB です。本番と同居している前のプロジェクトのため停止しました。"
    ;;
esac
