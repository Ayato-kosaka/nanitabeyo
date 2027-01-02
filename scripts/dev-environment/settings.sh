#!/usr/bin/env bash
# #2194 開発環境（API・アプリ）の接続先を、開発用の Supabase プロジェクトへ切り替える。
#
#   scripts/dev-environment/settings.sh inspect   現在の設定を確認する（値は表示しない）
#   scripts/dev-environment/settings.sh api       Cloud Run `api-development` の環境変数を登録する
#   scripts/dev-environment/settings.sh app       EAS の環境 `preview` と `development` の環境変数を登録する
#   scripts/dev-environment/settings.sh test-user  自動テスト用のログインを Supabase へ作成する
#   scripts/dev-environment/settings.sh schedule   定期処理（1 分ごと）を Cloud Scheduler へ登録する
#
# 【設計】
# - 対象は開発環境に固定し、引数では受け取らない。本番の値は変更しない（共有されている変数は、先に本番を切り離す）。
# - `api` は通信を切り替えない（--no-traffic）。切り替えは、検証を伴う api-deploy.yml で行う。
# - 値は環境変数で受け取り、出力しない。本リポジトリの workflow の実行記録は公開される。
# - Cloud Run の環境変数には「値」と「Secret Manager の参照」の 2 種類があり、参照を値で上書きすると
#   gcloud がエラーになるため、対象の参照だけを先に外す。
set -euo pipefail

SERVICE=api-development
REGION="${REGION:-asia-northeast1}"
: "${SUPABASE_PROJECT_REF:?開発用のプロジェクトの ref が未登録です}"
: "${SUPABASE_PROJECT_REF_PRODUCTION:?本番のプロジェクトの ref が未登録です}"
if [ "$SUPABASE_PROJECT_REF" = "$SUPABASE_PROJECT_REF_PRODUCTION" ]; then
  echo "::error::開発用と本番の ref が同一です。環境 development の SUPABASE_PROJECT_REF を確認してください。" >&2
  exit 1
fi

container_env() {
  gcloud run services describe "$SERVICE" --region "$REGION" --format=json |
    jq '[.spec.template.spec.containers[0].env[]?]'
}

inspect() {
  echo "## Cloud Run ($SERVICE)"
  container_env | jq -r '.[] | "\(.name)\t\(if .valueFrom then "参照" else "値" end)"' | sort
  container_env | jq -r '.[] | select(.name == "DATABASE_URL") | .value // "" | capture("@(?<host>[^/?]+)").host | "接続先: \(.)"' || true
  gcloud run services describe "$SERVICE" --region "$REGION" --format=json | jq -r '.spec.template |
    "上限: メモリ \(.spec.containers[0].resources.limits.memory // "既定") / CPU \(.spec.containers[0].resources.limits.cpu // "既定") / 同時処理 \(.spec.containerConcurrency // "既定") / 台数 \(.metadata.annotations["autoscaling.knative.dev/maxScale"] // "既定")"'
  echo "## EAS"
  (cd app-expo && pnpx eas-cli env:list --environment development --format long 2>/dev/null) |
    sed -nE 's/^(Name|Environments|Visibility|Scope) +/\1: /p'
}

api() {
  : "${DATABASE_URL:?}" "${SUPABASE_SERVICE_ROLE_KEY:?}" "${BUSINESS_TOKEN_SECRET:?}"
  bash scripts/assert-db-target.sh --environment development --schema public
  local file names refs origin
  file="$(mktemp)"
  trap 'rm -f "$file"' RETURN
  # AI サービスとの接続（#2281）で公開する URL。API の公開 URL は Cloud Run が決めるため、API が使っている値をそのまま使う
  origin="$(container_env | jq -r '.[] | select(.name == "CLOUD_RUN_URL") | .value // ""')"
  [ -n "$origin" ] || echo "::warning::CLOUD_RUN_URL が未登録のため、MCP_PUBLIC_URL を登録しません（AI サービスとの接続は提供されません）" >&2
  jq -n --arg ref "$SUPABASE_PROJECT_REF" --arg web "https://nanitabeyo-business-dev.web.app" --arg origin "$origin" '
    {
      DATABASE_URL: env.DATABASE_URL,
      DB_SCHEMA: "public",
      SUPABASE_URL: "https://\($ref).supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: env.SUPABASE_SERVICE_ROLE_KEY,
      # 新しいプロジェクトのログインは公開鍵（ES256）で検証する。共有の鍵による検証は使用しない
      SUPABASE_JWT_SECRET: ("unused-" + env.BUSINESS_TOKEN_SECRET | @base64),
      BUSINESS_TOKEN_SECRET: env.BUSINESS_TOKEN_SECRET,
      BUSINESS_CORS_ORIGIN: "\($web),http://localhost:5173",
      BUSINESS_WEB_BASE_URL: $web,
      BOOKING_OUTBOX_DISPATCH: "inline",
      PAYMENTS_PROVIDER: "fake",
      # 予約のメモの録音は、見本の文に変換する（本番では、設定しても無効になる）
      BOOKING_MEMO_TRANSCRIBER: "sample",
      # 設定値・権限・プロンプトは DB から読む（docs/runbooks/static-master.md）。書き出し先は本番と分ける
      STATIC_MASTER_SOURCE: "database",
      STATIC_MASTER_PUBLISH_DIR_PATH: "system/static-master/development"
    } + (if $origin == "" then {} else {MCP_PUBLIC_URL: $origin} end)' > "$file"
  names="$(jq -c 'keys' "$file")"
  refs="$(container_env | jq -r --argjson names "$names" '[.[] | select(.valueFrom and (.name | IN($names[]))) | .name] | join(",")')"
  if [ -n "$refs" ]; then
    gcloud run services update "$SERVICE" --region "$REGION" --no-traffic --quiet --remove-secrets="$refs"
  fi
  # 値をコマンド引数に記載しないよう、ファイルで渡す。--env-vars-file は「値」の項目をすべて置き換えるため、既存の値と合成する
  local merged
  merged="$(mktemp)"
  container_env | jq --slurpfile next "$file" '(map(select(.valueFrom | not) | {(.name): (.value // "")}) | add // {}) + $next[0]' > "$merged"
  gcloud run services update "$SERVICE" --region "$REGION" --no-traffic --quiet --env-vars-file="$merged"
  rm -f "$merged"
  echo "登録した項目: $(jq -r 'keys | join(", ")' "$file")"
}

eas() { FORCE_COLOR=0 pnpx eas-cli "$@"; }
# 値は出力せず、変更の有無の照合だけに使う
eas_digest() { # <環境> <変数名>
  local value
  value="$(eas env:get "$1" --variable-name "$2" --scope project --format short --non-interactive 2>/dev/null | sed -n "s/^$2=//p")"
  [ -n "$value" ] || return 1
  printf '%s' "$value" | sha256sum | cut -c1-64
}
eas_environments() { # <環境> <変数名> → その環境で使用している変数の、割り当て先の一覧
  eas env:get "$1" --variable-name "$2" --scope project --format long --non-interactive 2>/dev/null |
    sed -nE 's/^Environments +//p' | tr -d ' ' | tr ',' '\n' | sort | paste -sd, -
}

# `eas env:set development` は、変数が複数の環境で共有されている場合、本番を含むすべての環境の値を書き換える。
# 先に本番の割り当てを切り離し、本番の値が変わっていないことを照合する
app() {
  : "${SUPABASE_ANON_KEY:?}"
  cd app-expo
  set_value() { # <変数名> <値>
    local before after assigned
    assigned="$(eas_environments production "$1")"
    if [ -n "$assigned" ]; then
      before="$(eas_digest production "$1")" || { echo "::error::$1 の本番の値を確認できないため、停止しました。" >&2; exit 1; }
      if [ "$assigned" != "production" ]; then
        eas env:update production --variable-name "$1" --environment production --non-interactive >/dev/null
      fi
      [ "$(eas_environments production "$1")" = "production" ] ||
        { echo "::error::$1 の本番の割り当てを分離できないため、停止しました。" >&2; exit 1; }
    fi
    eas env:set --environment preview --environment development --name "$1" --value "$2" \
      --visibility plaintext --scope project --type string --non-interactive >/dev/null
    if [ -n "$assigned" ]; then
      after="$(eas_digest production "$1")" || after=""
      [ "$before" = "$after" ] || { echo "::error::$1 の本番の値が変わりました。直ちに元の値へ戻してください。" >&2; exit 1; }
      echo "登録した項目: $1（本番の値は変更なし）"
    else
      echo "登録した項目: $1（本番には未登録の項目）"
    fi
  }
  set_value EXPO_PUBLIC_SUPABASE_URL "https://${SUPABASE_PROJECT_REF}.supabase.co"
  set_value EXPO_PUBLIC_SUPABASE_ANON_KEY "$SUPABASE_ANON_KEY"
  set_value EXPO_PUBLIC_DB_SCHEMA public
}

# 自動テスト用のログインを、開発用の Supabase へ作成する。作成済みの場合はパスワードだけを合わせる。
# メールアドレスは出力しない（workflow の実行記録は公開される）
test-user() {
  : "${SUPABASE_SERVICE_ROLE_KEY:?}" "${TEST_USER_EMAIL:?}" "${TEST_USER_PASSWORD:?}"
  local origin="https://${SUPABASE_PROJECT_REF}.supabase.co/auth/v1/admin/users" headers reply id
  headers="$(mktemp)" reply="$(mktemp)"
  trap 'rm -f "$headers" "$reply"' RETURN
  printf 'apikey: %s\nAuthorization: Bearer %s\nContent-Type: application/json\n' \
    "$SUPABASE_SERVICE_ROLE_KEY" "$SUPABASE_SERVICE_ROLE_KEY" > "$headers"
  local status
  status="$(jq -n '{email: env.TEST_USER_EMAIL, password: env.TEST_USER_PASSWORD, email_confirm: true}' |
    curl -sS -o "$reply" -w '%{http_code}' -H "@$headers" --data-binary @- "$origin")"
  if [ "$status" = 200 ]; then
    echo "自動テスト用のログインを作成しました"
    return
  fi
  if [ "$status" != 422 ] || [ "$(jq -r '.error_code // ""' "$reply")" != email_exists ]; then
    echo "::error::ログインを作成できませんでした（HTTP $status $(jq -r '.error_code // ""' "$reply")）" >&2
    exit 1
  fi
  id="$(curl -sS -H "@$headers" "$origin?page=1&per_page=1000" |
    jq -r '.users[] | select((.email // "" | ascii_downcase) == (env.TEST_USER_EMAIL | ascii_downcase)) | .id')"
  [ -n "$id" ] || { echo "::error::作成済みのログインを特定できませんでした" >&2; exit 1; }
  status="$(jq -n '{password: env.TEST_USER_PASSWORD, email_confirm: true}' |
    curl -sS -o /dev/null -w '%{http_code}' -X PUT -H "@$headers" --data-binary @- "$origin/$id")"
  [ "$status" = 200 ] || { echo "::error::パスワードを更新できませんでした（HTTP $status）" >&2; exit 1; }
  echo "自動テスト用のログインは作成済みのため、パスワードを合わせました"
}

# 定期処理は `/internal/schedule/run` の 1 件だけを登録する。中身の一覧は api/src/internal/schedule/scheduled-tasks.ts。
# 呼び出し元の照合（OIDC）に使う URL とサービスアカウントは、API が使っている値をそのまま使う
schedule() {
  local job=dev-schedule location env url account verb=create
  env="$(container_env)"
  url="$(jq -r '.[] | select(.name == "CLOUD_RUN_URL") | .value // ""' <<< "$env")"
  account="$(jq -r '.[] | select(.name == "TASKS_INVOKER_SA") | .value // ""' <<< "$env")"
  location="$(jq -r '.[] | select(.name == "TASKS_LOCATION") | .value // ""' <<< "$env")"
  [ -n "$url" ] && [ -n "$account" ] ||
    { echo "::error::API の CLOUD_RUN_URL と TASKS_INVOKER_SA を確認できません" >&2; exit 1; }
  location="${location:-$REGION}"
  if gcloud scheduler jobs describe "$job" --location "$location" >/dev/null 2>&1; then verb=update; fi
  gcloud scheduler jobs "$verb" http "$job" --location "$location" --quiet \
    --schedule "* * * * *" --time-zone Asia/Tokyo --attempt-deadline 60s \
    --http-method POST --uri "$url/internal/schedule/run" \
    --oidc-service-account-email "$account" --oidc-token-audience "$url" >/dev/null
  gcloud scheduler jobs describe "$job" --location "$location" --format='value(state,schedule)'
}

case "${1:-}" in
  inspect | api | app | test-user | schedule) "$1" ;;
  *) sed -n '4,8p' "${BASH_SOURCE[0]}" >&2; exit 2 ;;
esac
