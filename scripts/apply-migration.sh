#!/bin/bash
# migration を手元または CI から DB へ流す。
#
#   scripts/apply-migration.sh [<ここから>] [<ここまで>]     どちらもファイル名（省略すると先頭 / 最後尾）
#
# 接続先は DATABASE_URL、流す先のスキーマは DB_SCHEMA。環境変数に DATABASE_URL が無ければ
# scripts/.env から 2 つとも読む（片方だけ混ぜると、思っていない DB へ流れる）。
# 適用の記録は DB に残らない。何をいつ流すかの規則は infra/supabase/migrations/README.md。
set -euo pipefail

if [ -z "${DATABASE_URL:-}" ]; then
  unset DB_SCHEMA
  set -a
  source scripts/.env
  set +a
fi

if [ -z "${DATABASE_URL:-}" ] || [ -z "${DB_SCHEMA:-}" ]; then
  echo "❌ DATABASE_URL と DB_SCHEMA の両方が要ります"
  exit 1
fi
export DATABASE_URL DB_SCHEMA

FILES="$(bash scripts/list-migrations.sh "${1:-}" "${2:-}")"
echo "── 流すもの（スキーマ: $DB_SCHEMA）──"
echo "$FILES"

# 流し始める前に止める。途中で止まると «半分だけ当たった DB» が残る
bash scripts/assert-db-target.sh --schema "$DB_SCHEMA"
xargs node scripts/assert-shared-schema-safe.mjs <<< "$FILES"

while IFS= read -r FILE; do
  echo "📄 Applying: $FILE (schema: $DB_SCHEMA)"

  # ⚠️ 失敗を 0 で返さないこと。CI では «緑のまま当たっていない» が一番見つけにくい
  if ! psql "$DATABASE_URL" --set ON_ERROR_STOP=on <<SQL
SET search_path TO $DB_SCHEMA, extensions;
\i $FILE
SQL
  then
    echo "❌ マイグレーション中にエラーが発生しました（$FILE）。処理を中断します。"
    exit 1
  fi
done <<< "$FILES"
