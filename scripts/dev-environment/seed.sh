#!/usr/bin/env bash
# #2194 開発環境に初期データを入れる。使い方の全体は README.md。
#
#   scripts/dev-environment/seed.sh store  [--today 2026-12-26]    架空の会社 1・店 3 の予約・顧客・メニューなど
#   scripts/dev-environment/seed.sh logins                          役割ごとのログインと、オーナーのログイン
#   scripts/dev-environment/seed.sh trial                           店舗の新規登録と、二段階認証を試すためのデータ
#   scripts/dev-environment/seed.sh photos <写真のフォルダ>         料理・コース・店舗の写真と動画（API を通して登録する）
#
# いずれも、再実行しても同じ内容になる。書き込んでよい接続先かは target.sh が先に照合する。
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
command="${1:-}"
shift || true

case "$command" in
  store)
    export SEED_DB_SCHEMA="${SEED_DB_SCHEMA:-public}"
    bash "$HERE/target.sh" "${SEED_DATABASE_URL:-}"
    # Prisma Client は、生成したときのスキーマの表を読み書きする。合っていないと、別のスキーマへ書くか途中で落ちる
    if ! grep -q "@@schema(\"$SEED_DB_SCHEMA\")" "$ROOT/shared/prisma/schema.prisma"; then
      echo "::error::Prisma Client が $SEED_DB_SCHEMA 用に生成されていません。使い捨ての作業コピーで次を実行してください:" >&2
      echo "  node scripts/retarget-prisma-schema.mjs $SEED_DB_SCHEMA && pnpm -C api exec prisma generate --schema prisma/schema.prisma --config ../prisma.config.ts" >&2
      exit 1
    fi
    ;;
  logins | trial) bash "$HERE/target.sh" "${SEED_DATABASE_URL:-}" ;;
  photos) [ -d "${1:-}" ] || { echo "写真のフォルダがありません: ${1:-（指定なし）}" >&2; exit 1; } ;;
  *)
    sed -n '4,7p' "${BASH_SOURCE[0]}" >&2
    exit 2
    ;;
esac
[ "$command" = photos ] && set -- "$(cd "$1" && pwd)"

cd "$ROOT/api"
export NODE_ENV=development
export NODE_PATH="$ROOT/api/node_modules:$ROOT/node_modules/.pnpm/node_modules"
exec node -r ts-node/register/transpile-only -r tsconfig-paths/register "$HERE/seed/$command.ts" "$@"
