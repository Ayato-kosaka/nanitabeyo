#!/bin/bash
# =============================================================================
# DB を変える前・API を出す前に止める検査の自己テスト。
# **本物の Postgres に当てて、止めるべきときに実際に止まることを見る。**
#
#   対象: assert-db-ready-for-api / assert-db-target / retarget-prisma-schema / list-migrations / apply-migration /
#         restaurant-reports/check_against_database.py（報告の自由入力が外へ出ないこと）
#
# 使い方: bash scripts/test-db-guards.sh
#   接続先は Postgres の標準の環境変数（PGHOST / PGPORT / PGUSER / PGPASSWORD）。
#   DB を作れるロールと、btree_gist・citext・pg_trgm・pgcrypto（postgresql-contrib）・psycopg2 が要る。
#   自分用の DB を作り、終わったら消す。
#
# 【設計】ここで一番大事なのは «通ること» ではなく «止めるべきときに止まること»。
# api-deploy.yml の検査は、壊れたまま 3 か月のあいだ緑だった（#1946）。
# =============================================================================
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 1
export PGHOST="${PGHOST:-localhost}" PGPORT="${PGPORT:-5432}" PGUSER="${PGUSER:-postgres}"
export PGOPTIONS="${PGOPTIONS:---client-min-messages=warning}"
unset DATABASE_URL MIGRATION_DIR
TEMPLATE_DB="nb_guard_tpl_$$"
READY_DB="nb_guard_ready_$$"
EMPTY_DB="nb_guard_empty_$$"
WORK="$(mktemp -d)"
SCHEMA_FILE="api/prisma/schema.prisma"
drop() { psql -X -q -d postgres -c "DROP DATABASE IF EXISTS \"$1\" WITH (FORCE)" >/dev/null; }
cleanup() {
  for db in "$READY_DB" "$EMPTY_DB" "$TEMPLATE_DB"; do drop "$db"; done
  rm -rf "$WORK"
}
trap cleanup EXIT

pass=0
fail=0
check() { # check <説明> <期待(ok|ng)> <出力に含まれるべき文字列（空なら見ない）> <コマンド...>
  local label="$1" want="$2" needle="$3" got="ok"
  shift 3
  "$@" >"$WORK/out" 2>&1 || got="ng"
  if [ "$got" = "$want" ] && [[ "$(cat "$WORK/out")" == *"$needle"* ]]; then
    echo "  ✅ $label"
    pass=$((pass + 1))
  else
    echo "  ❌ $label（期待 $want / 実際 $got / 出力に «$needle» が要る）"
    sed 's/^/       /' "$WORK/out" | tail -15
    fail=$((fail + 1))
  fi
}
db_url() { # migration と同じ «表の持ち主» で繋ぐ URL
  local auth="$PGUSER${PGPASSWORD:+:$PGPASSWORD}"
  if [[ "$PGHOST" == /* ]]; then echo "postgresql://$auth@localhost:$PGPORT/$1?host=$PGHOST"; else echo "postgresql://$auth@$PGHOST:$PGPORT/$1"; fi
}
run_sql() { psql -X -q -v ON_ERROR_STOP=1 -d "$1" -c "$2" >/dev/null 2>&1; }

# ── DB の用意: «Supabase のプロジェクトを作った直後» と同じ形にして、migration を先頭から全部流す ──
# 置くのは migration が実際に触っている物だけ。ロールは DB ではなくサーバー全体に付くので、何度でも通る形にする。
prepare() {
  createdb "$1" -T template0 && psql -X -q -v ON_ERROR_STOP=1 -d "$1" <<'SQL'
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_api_rw'] LOOP
    BEGIN
      EXECUTE format('CREATE ROLE %I NOLOGIN', r);
    EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
    END;
  END LOOP;
END $$;
CREATE SCHEMA extensions;
CREATE SCHEMA auth;
CREATE TABLE auth.users (
  id           uuid PRIMARY KEY,
  email        text NULL,
  is_anonymous boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
GRANT USAGE ON SCHEMA extensions, auth TO anon, authenticated, service_role;
CREATE SCHEMA dev;
SQL
}
# postgis の無い Postgres（手元）では、表の定義が通るだけの型と関数で代用する。距離の検索は試さない
without_postgis() {
  psql -X -q -v ON_ERROR_STOP=1 -d "$1" <<'SQL'
CREATE DOMAIN extensions.geography AS point;
CREATE FUNCTION extensions.st_makepoint(double precision, double precision) RETURNS point
  LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT point($1, $2) $$;
CREATE FUNCTION extensions.st_setsrid(point, integer) RETURNS point
  LANGUAGE sql IMMUTABLE STRICT AS $$ SELECT $1 $$;
SQL
  mkdir "$WORK/all"
  for file in infra/supabase/migrations/*.sql; do
    sed '/CREATE EXTENSION.*postgis/d; s/GEOGRAPHY(Point, *4326)/geography/I' "$file" >"$WORK/all/$(basename "$file")"
  done
}
prepare "$TEMPLATE_DB" || exit 1
ALL=infra/supabase/migrations
if ! run_sql "$TEMPLATE_DB" 'CREATE EXTENSION postgis WITH SCHEMA extensions'; then
  echo "postgis を読み込めないため、型と関数を代用して作ります"
  without_postgis "$TEMPLATE_DB" || exit 1
  ALL="$WORK/all"
fi
echo "── migration を先頭から全部流す ──"
DATABASE_URL="$(db_url "$TEMPLATE_DB")" DB_SCHEMA=dev MIGRATION_DIR="$ALL" \
  bash scripts/apply-migration.sh >"$WORK/all.log" 2>&1 || { tail -20 "$WORK/all.log"; exit 1; }
echo "  ✅ $(grep -c 'Applying' "$WORK/all.log") 本"

clone() { drop "$READY_DB"; createdb "$READY_DB" -T "$TEMPLATE_DB"; }
clone || exit 1
createdb "$EMPTY_DB" -T template0 || exit 1
READY="$(db_url "$READY_DB")"
EMPTY="$(db_url "$EMPTY_DB")"

echo "── assert-db-ready-for-api: コードに DB が足りているか ──"
ready() { DATABASE_URL="$1" node scripts/assert-db-ready-for-api.mjs "${@:2}"; }
with_change() { # with_change <DDL> … その変更だけを入れて検査し、次の検査の前に元へ戻す
  clone
  run_sql "$READY_DB" "$1" || { echo "テストの DDL が流れません: $1"; return 9; }
  ready "$READY"
}
check "全部の migration を当てた DB は通る" ok "満たしています" ready "$READY"
check "空の DB は止まる" ng "表 dev.restaurants が無い" ready "$EMPTY"
check "--allow-behind なら空の DB でも続ける" ok "allow_schema_behind=true" ready "$EMPTY" --allow-behind
check "繋がらない DB は «足りている» と言わない" ng "比べられませんでした" ready "postgresql://nobody@localhost:1/none"
check "接続文字列が無ければ止まる" ng "DATABASE_URL" ready ""
check "表が 1 つ足りない" ng "表 dev.share_links が無い" with_change 'DROP TABLE dev.share_links CASCADE'
check "列が 1 つ足りない" ng "列 dev.restaurants.image_path が無い" with_change 'ALTER TABLE dev.restaurants DROP COLUMN image_path'
check "複数の変更がまとまった文でも、足りない列を拾う" ng "列 dev.restaurants.image_path が無い" \
  with_change 'ALTER TABLE dev.restaurants DROP COLUMN image_path, ADD COLUMN aaa text, ADD COLUMN zzz text'
check "DB だけにある必須・既定値なしの列" ng "列 dev.restaurants.legacy は必須・既定値なし" \
  with_change 'ALTER TABLE dev.restaurants ADD COLUMN legacy jsonb NOT NULL'
check "DB だけにある列でも、既定値があれば通る" ok "" \
  with_change "ALTER TABLE dev.restaurants ADD COLUMN legacy jsonb NOT NULL DEFAULT '{}', ADD COLUMN memo text"
check "コードは空を許すのに、DB では必須" ng "列 dev.restaurants.image_path は必須なのに" \
  with_change 'ALTER TABLE dev.restaurants ALTER COLUMN image_path SET NOT NULL'
check "コードが当てにしている既定値が無い" ng "既定値が無い" \
  with_change 'ALTER TABLE dev.restaurants ALTER COLUMN created_at DROP DEFAULT'
check "型の値が足りない" ng "に値 'refunded' が無い" with_change "
  CREATE TYPE dev.tmp_status AS ENUM ('pending', 'paid');
  ALTER TABLE dev.payouts ALTER COLUMN status DROP DEFAULT;
  ALTER TABLE dev.payouts ALTER COLUMN status TYPE dev.tmp_status USING status::text::dev.tmp_status;
  DROP TYPE dev.payout_status;
  ALTER TYPE dev.tmp_status RENAME TO payout_status"

echo "── list-migrations / apply-migration: «ここから ここまで» ──"
mkdir -p "$WORK/m"
for n in 1 2 3; do echo "CREATE TABLE IF NOT EXISTS t$n (id int);" >"$WORK/m/2026010${n}T0000_t$n.sql"; done
list() { MIGRATION_DIR="$WORK/m" bash scripts/list-migrations.sh "$@"; }
same() { local want="$1"; shift; local got; got="$("$@" | xargs -n1 basename | cut -c15-16 | xargs)" || return 1; echo "$got"; [ "$got" = "$want" ]; }
check "指定なしは全部" ok "" same "t1 t2 t3" list
check "ここから" ok "" same "t2 t3" list 20260102T0000_t2.sql
check "ここから ここまで" ok "" same "t1 t2" list 20260101T0000_t1.sql 20260102T0000_t2.sql
check "1 本だけ" ok "" same "t2" list 20260102T0000_t2.sql 20260102T0000_t2.sql
check "名前の打ち間違いは «全部流す» にならず止まる" ng "見つかりません" list 20260102T0000_typo.sql
check "終わりの打ち間違いも止まる" ng "見つかりません" list 20260101T0000_t1.sql 20260102T0000_typo.sql
check "終わりが始まりより前なら止まる" ng "より前" list 20260103T0000_t3.sql 20260101T0000_t1.sql
check "パスを渡しても外のファイルは選べない" ng "見つかりません" list "../m/20260101T0000_t1.sql"

apply() { DATABASE_URL="$EMPTY" DB_SCHEMA=dev MIGRATION_DIR="$WORK/m" bash scripts/apply-migration.sh "$@"; }
tables() { psql -XAtd "$EMPTY_DB" -c "select coalesce(string_agg(tablename, ' ' order by 1), '(無し)') from pg_tables where schemaname = 'dev'"; }
run_sql "$EMPTY_DB" 'CREATE SCHEMA dev; CREATE SCHEMA extensions'
check "打ち間違えたら 1 本も流れない" ng "見つかりません" apply 20260102T0000_typo.sql
check "　（DB も空のまま）" ok "(無し)" tables
check "2 本目までを流す" ok "Applying" apply 20260101T0000_t1.sql 20260102T0000_t2.sql
check "　（3 本目は流れていない）" ok "" test "$(tables)" = "t1 t2"
echo "SELECT 壊れた SQL;" >"$WORK/m/20260104T0000_broken.sql"
check "SQL が失敗したら終了コードも失敗" ng "20260104T0000_broken.sql" apply 20260104T0000_broken.sql

echo "── assert-db-target: 接続先は思っている DB か ──"
OLD=aaaaaaaaaaaaaaaaaaaa NEW=bbbbbbbbbbbbbbbbbbbb
pooler() { echo "postgresql://postgres.$1:p%40ss@aws-0-ap-northeast-1.pooler.supabase.com:6543/postgres?pgbouncer=true"; }
target() { # target <URL> <この環境の ref> <本番の ref> <引数...>
  DATABASE_URL="$1" SUPABASE_PROJECT_REF="$2" SUPABASE_PROJECT_REF_PRODUCTION="$3" bash scripts/assert-db-target.sh "${@:4}"
}
check "変数が未設定なら、警告だけで今までどおり通す" ok "::warning::" target "$(pooler $OLD)" "" "" --environment development --schema dev
check "一致すれば通る（プーラー）" ok "期待どおり" target "$(pooler $OLD)" $OLD "" --environment production --schema public
check "一致すれば通る（直結）" ok "期待どおり" target "postgresql://postgres:x@db.$OLD.supabase.co:5432/postgres" $OLD "" --environment production --schema public
check "専用のロール名でも読める" ok "期待どおり" target "postgresql://app_rw.$OLD:x@aws-0-ap-northeast-1.pooler.supabase.com:5432/postgres" $OLD ""
check "違うプロジェクトなら止まる" ng "接続先が違います" target "$(pooler $OLD)" $NEW "" --environment development --schema public
check "読み取れない接続先は、期待があるなら止まる" ng "接続先が違います" target "postgresql://postgres@localhost:5432/x" $OLD ""
check "開発なのに public、変数が未設定なら止まる" ng "登録が要ります" target "$(pooler $OLD)" "" "" --environment development --schema public
check "開発なのに本番のプロジェクトを指していたら止まる" ng "本番のプロジェクト" target "$(pooler $OLD)" $OLD $OLD --environment development --schema public
check "分けたあとの開発（public）は通る" ok "期待どおり" target "$(pooler $NEW)" $NEW $OLD --environment development --schema public
check "本番なのに public 以外なら止まる" ng "public だけ" target "$(pooler $OLD)" $OLD $OLD --environment production --schema dev
check "調査用の環境は、登録が済むまで使えない" ng "読み取り専用のロール" target "$(pooler $OLD)" "" "" --environment production-readonly
check "調査用の環境が、書けるロールで登録されていたら止まる" ng "postgres ロール" target "$(pooler $OLD)" $OLD "" --environment production-readonly
check "調査用の環境（読み取り専用のロール）は通る" ok "期待どおり" target "postgresql://readonly.$OLD:x@aws-0-ap-northeast-1.pooler.supabase.com:5432/postgres" $OLD "" --environment production-readonly
check "接続文字列が空なら止まる" ng "空です" target "" "" ""
target "$(pooler $OLD)" $NEW "" >"$WORK/leak" 2>&1
check "パスワードを出さない" ng "" grep -qE 'p%40ss|p@ss|pooler' "$WORK/leak"

echo "── retarget-prisma-schema: スキーマ名の差し替え ──"
retarget() { cp "$SCHEMA_FILE" "$WORK/s.prisma"; [ -z "${2:-}" ] || sed -i "$2" "$WORK/s.prisma"; node scripts/retarget-prisma-schema.mjs "$1" --file "$WORK/s.prisma"; }
check "本番向けに書き換わる" ok "" retarget public
check "　（dev が 1 つも残らない）" ng "" grep -nE '"dev"' "$WORK/s.prisma"
check "　（Prisma が読める形のまま）" ok "is valid" env DATABASE_URL="$READY" pnpm -C api exec prisma validate --schema "$WORK/s.prisma" --config ../prisma.config.ts
check "既定値の式に前のスキーマ名が残っていたら止まる" ng "残っています" retarget public 's/gen_random_uuid()/dev.gen_id()/'
check "知らない向き先は止まる" ng "どちらか" retarget test

echo "── 店舗情報の報告の起票: 自由入力・報告者が Issue にもログにも出ない ──"
clone
check "起票・予行・DB のエラーのどれでも出ない" ok "OK" \
  env DATABASE_URL="$READY" python3 scripts/restaurant-reports/check_against_database.py

echo "── workflow が検査を正しい順で呼んでいるか ──"
line() { grep -nF -- "$2" ".github/workflows/$1" | sed -n 1p | cut -d: -f1; }
before() { local a b; a="$(line "$1" "$2")"; b="$(line "$1" "$3")"; echo "$2=$a / $3=$b"; [ -n "$a" ] && [ -n "$b" ] && [ "$a" -lt "$b" ]; }
check "api-deploy: DB の検査は、イメージを作るより前" ok "" before api-deploy.yml "run: node scripts/assert-db-ready-for-api.mjs" "gcloud builds submit"
check "api-deploy: スキーマ名の差し替えは、その検査より前" ok "" before api-deploy.yml "node scripts/retarget-prisma-schema.mjs" "run: node scripts/assert-db-ready-for-api.mjs"
check "api-deploy: 接続先の照合は、その検査より前" ok "" before api-deploy.yml "bash scripts/assert-db-target.sh" "run: node scripts/assert-db-ready-for-api.mjs"
check "api-deploy: 検査の失敗を捨てていない" ng "" grep -nE 'assert-db-(ready|target).*\|\|' .github/workflows/api-deploy.yml
check "db-migrate: 接続先の照合は、適用より前" ok "" before db-migrate.yml "bash scripts/assert-db-target.sh" "bash scripts/apply-migration.sh"
check "db-migrate: 同居の検査は、適用より前" ok "" before db-migrate.yml "node scripts/assert-shared-schema-safe.mjs" "bash scripts/apply-migration.sh"
check "db-migrate: 画面に出す一覧も list-migrations.sh から作る" ok "" before db-migrate.yml "bash scripts/list-migrations.sh" "bash scripts/apply-migration.sh"

echo
echo "pass $pass / fail $fail"
[ "$fail" -eq 0 ]
