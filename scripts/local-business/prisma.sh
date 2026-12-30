#!/usr/bin/env bash
# #2194 migration を直したあと、手元の DB から api/prisma/schema.prisma と shared/prisma を作り直す。
#
#   scripts/local-business/prisma.sh
#
# 【設計】scripts/db-pull.sh は Supabase に当てた後の取り直し用。まだどこにも当てていない migration の型は、
# 雛形の DB（db.sh）から取る。一般向けの model は 1 欄も変えない（merge-prisma-schema.mjs）。
set -euo pipefail
export DB_SCHEMA=dev # コミットしている schema.prisma は dev で書かれている（デプロイ時に差し替える）
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
SCHEMA_FILE="$ROOT/api/prisma/schema.prisma"
DB="nb_prisma_$$"
WORK="$(mktemp -d)"
trap '"$HERE/db.sh" drop "$DB"; rm -r "$WORK"' EXIT

"$HERE/db.sh" clone "$DB"
export DATABASE_URL
DATABASE_URL="$("$HERE/db.sh" url "$DB" | sed "s#nb_api:nb_api#${PGUSER:-postgres}${PGPASSWORD:+:$PGPASSWORD}#")"

# 対象のスキーマは雛形が正。足すときは schema.template.prisma の 1 行を直す
SCHEMAS="$(sed -n "s/__SCHEMA__/$DB_SCHEMA/; s/^ *schemas *= *\(\[[^]]*\]\).*/\1/p" "$ROOT/api/prisma/schema.template.prisma")"
sed "s/^\( *schemas *= *\)\[.*\]/\1$SCHEMAS/" "$SCHEMA_FILE" >"$WORK/schema.prisma"

cd "$ROOT/api"
pnpm exec prisma db pull --schema "$WORK/schema.prisma" --config ../prisma.config.ts >"$WORK/pull.log" 2>&1 ||
  { tail -40 "$WORK/pull.log" >&2; exit 1; }
if grep -n '@@map(' "$WORK/schema.prisma"; then
  echo "表の名前が別のスキーマと重複しています（上の model）。migration 側で名前を変えてください" >&2
  exit 1
fi
git -C "$ROOT" show origin/main:api/prisma/schema.prisma >"$WORK/released.prisma"
node "$HERE/merge-prisma-schema.mjs" "$WORK/released.prisma" "$SCHEMA_FILE" "$WORK/schema.prisma" "$WORK/merged.prisma"
pnpm exec prisma validate --schema "$WORK/merged.prisma" --config ../prisma.config.ts >"$WORK/validate.log" 2>&1 ||
  { cat "$WORK/validate.log" >&2; exit 1; }
cp "$WORK/merged.prisma" "$SCHEMA_FILE"
pnpm exec prisma format --schema prisma/schema.prisma --config ../prisma.config.ts >/dev/null
pnpm exec prisma generate --schema prisma/schema.prisma --config ../prisma.config.ts
