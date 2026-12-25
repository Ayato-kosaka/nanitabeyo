#!/usr/bin/env bash
# #2242 手元の API の DB に、見本の 3 店舗（半年分の予約・来店・掲載実績）を登録する。
# 分析・日報・台帳を、記録の入った状態で確認するときに使う。
#
#   scripts/local-business/samples.sh                    登録する（再実行すると、3 店舗だけ登録し直す）
#   scripts/local-business/samples.sh --today 2026-12-26 当日とみなす営業日を指定する
#
# 先に api.sh を起動しておく。ログインに使う鍵は api.sh が表示したものと同じで、店舗の切り替えに 3 店舗が増える。
# 料理の写真は、`scripts/dev-environment/seed.sh photos` で品へ登録してから再実行すると、投稿にも付く。
#
# 【設計】登録する内容は、開発環境の初期データ（scripts/dev-environment/seed/）と同じものを使う。
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DB="${NB_LOCAL_DB:-nb_local}"
HOST="${PGHOST:-/tmp}" PORT_DB="${PGPORT:-55440}" OWNER="${PGUSER:-postgres}" SCHEMA="${DB_SCHEMA:-dev}"

[ -n "$("$HERE/db.sh" origin "$DB")" ] || { echo "$DB がありません。先に scripts/local-business/api.sh を起動してください" >&2; exit 1; }

# 店舗マスターの行を足すので、API の役割ではなく DB の所有者で接続する
export SEED_DATABASE_URL="postgresql://$OWNER@localhost:$PORT_DB/$DB?host=$HOST&sslmode=disable&options=-csearch_path%3D$SCHEMA%2Cextensions"
export SEED_DB_SCHEMA="$SCHEMA"
export SEED_TOKEN_SECRET="${SEED_TOKEN_SECRET:-local-business-token-secret-not-a-real-key}"
export SEED_MEDIA_BASE_URL="${SEED_MEDIA_BASE_URL:-http://localhost:${PORT:-3310}/v1/store-media}"
bash "$HERE/../dev-environment/seed.sh" store "$@"

# 手元のオーナー・店長・スタッフ・閲覧の 4 人を、見本の会社にも同じ役割で加える
psql -X -q -v ON_ERROR_STOP=1 -h "$HOST" -p "$PORT_DB" -U "$OWNER" -d "$DB" <<'SQL'
WITH company AS (
  SELECT id FROM business.organizations WHERE name = '見本フーズ株式会社'
), added AS (
  INSERT INTO business.members (organization_id, user_id, display_name, email)
  SELECT company.id, m.user_id, m.display_name, 'local-' || m.email
    FROM business.members m CROSS JOIN company
   WHERE m.organization_id = '00000000-0000-4000-8000-000000000001'
     AND NOT EXISTS (SELECT 1 FROM business.members x WHERE x.organization_id = company.id AND x.user_id = m.user_id)
  RETURNING id, user_id
)
INSERT INTO business.member_roles (member_id, role)
SELECT added.id, r.role
  FROM added
  JOIN business.members m ON m.user_id = added.user_id AND m.organization_id = '00000000-0000-4000-8000-000000000001'
  JOIN business.member_roles r ON r.member_id = m.id;
SQL
echo "登録しました。画面を再読み込みすると、店舗の切り替えに見本の 3 店舗が表示されます"
