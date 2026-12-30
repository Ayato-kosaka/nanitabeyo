#!/usr/bin/env bash
# #2194 店向けの画面から使える API を、手元で 1 コマンドで立てる。
#
#   scripts/local-business/api.sh            起動する（DB が無ければ作り、見本の店を入れる）
#   scripts/local-business/api.sh --reset    DB を作り直してから起動する（予約は «今日» を中心に入り直す）
#   PORT=3311 NB_LOCAL_DB=nb_local_2 scripts/local-business/api.sh   もう 1 つ立てる
#   NB_LOG=1 scripts/local-business/api.sh   SQL とすべての記録を出す
#
# 起動すると、画面に貼る鍵（オーナー・店長・スタッフ・閲覧・共用端末）と PIN を出す。鍵は立て直しても使える。
# 入っているもの: 練習用の店 1 つと、店舗認証の済んだ店 1 つ。どちらも昨日から 7 日先までの予約つき。
# 分析や日報を記録の入った状態で見るときは、起動した後に samples.sh を実行する（見本の 3 店舗・半年分）。
#
# 本物の外部サービス（Supabase・Google・LLM）には 1 つもつながらない。.env も読まない。
# DB の接続先は scripts/local-business/db.sh の先頭。
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
API="$(cd "$HERE/../../api" && pwd)"
export NB_LOCAL_DB="${NB_LOCAL_DB:-nb_local}"
export PORT="${PORT:-3310}"

template="$("$HERE/db.sh" template)"
made_from="$("$HERE/db.sh" origin "$NB_LOCAL_DB")"
if [[ "${1:-}" == "--reset" || -z "$made_from" ]]; then
  "$HERE/db.sh" clone "$NB_LOCAL_DB"
elif [[ "$made_from" != "$template" ]]; then
  echo "migration が変わっています。--reset を付けて DB を作り直してください" >&2
  exit 1
fi

cd "$API"
# shared/ のファイルから見える zod・Prisma の実行部と、型だけのつもりで import された express を見えるように
# （型検査をせずに動かすので、型だけの import も実体を探しにいく）
export NODE_PATH="$API/node_modules:$API/../node_modules/.pnpm/node_modules"
exec node -r ts-node/register/transpile-only -r tsconfig-paths/register test/integration/support/local-server.ts
