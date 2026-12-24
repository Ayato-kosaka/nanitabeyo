#!/bin/bash
# migration の «どこから どこまで» を決める唯一の場所。1 行 1 ファイルでパスを出す。
#
#   scripts/list-migrations.sh [<ここから>] [<ここまで>]     どちらもファイル名（省略すると先頭 / 最後尾）
#
# 【設計】db-migrate.yml の画面に出す一覧と、apply-migration.sh が実際に流す一覧を別々に
# 計算すると、«見て承認したもの» と «流れたもの» がずれうる。だから両方がこれを呼ぶ。
# 名前が見つからないときは 1 本も出さずに落ちる（以前は «全部流す» に倒れていた）。
set -euo pipefail

DIR="${MIGRATION_DIR:-infra/supabase/migrations}"
FROM="${1:-}"
TO="${2:-}"

die() { echo "❌ $1" >&2; exit 1; }

for name in "$FROM" "$TO"; do
  if [ -n "$name" ] && { [[ "$name" == */* ]] || [ ! -f "$DIR/$name" ]; }; then
    die "migration が見つかりません: $DIR/$name（1 本も流しません）"
  fi
done
if [ -n "$FROM" ] && [ -n "$TO" ] && [[ "$TO" < "$FROM" ]]; then
  die "終わりの位置（$TO）が始まり（$FROM）より前です"
fi

shopt -s nullglob
export LC_ALL=C
found=0
for path in "$DIR"/*.sql; do
  name="$(basename "$path")"
  if [ -n "$FROM" ] && [[ "$name" < "$FROM" ]]; then continue; fi
  if [ -n "$TO" ] && [[ "$name" > "$TO" ]]; then continue; fi
  echo "$path"
  found=1
done
[ "$found" -eq 1 ] || die "migration が 1 本もありません: $DIR"
