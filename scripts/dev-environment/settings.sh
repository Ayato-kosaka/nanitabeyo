#!/usr/bin/env bash
# #2194 開発環境（API・アプリ）の接続先を、開発用の Supabase プロジェクトへ切り替える。
#
#   scripts/dev-environment/settings.sh inspect   現在の設定を確認する（値は表示しない）
#   scripts/dev-environment/settings.sh api       Cloud Run `api-development` の環境変数を登録する
#   scripts/dev-environment/settings.sh app       EAS の環境 `development` の環境変数を登録する
#
# 【設計】
# - 対象は開発環境に固定し、引数では受け取らない。本番のサービス名・環境名は、このファイルに記載しない。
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
  echo "## EAS"
  (cd app-expo && pnpx eas-cli env:list --environment development --format long 2>/dev/null) |
    sed -nE 's/^(Name|Environments|Visibility|Scope) +/\1: /p'
}

api() {
  : "${DATABASE_URL:?}" "${SUPABASE_SERVICE_ROLE_KEY:?}" "${BUSINESS_TOKEN_SECRET:?}"
  bash scripts/assert-db-target.sh --environment development --schema public
  local file names refs
  file="$(mktemp)"
  trap 'rm -f "$file"' RETURN
  jq -n --arg ref "$SUPABASE_PROJECT_REF" --arg web "https://nanitabeyo-business-dev.web.app" '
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
      PAYMENTS_PROVIDER: "fake"
    }' > "$file"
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

app() {
  : "${SUPABASE_ANON_KEY:?}"
  cd app-expo
  set_value() {
    pnpx eas-cli env:set development --name "$1" --value "$2" --visibility plaintext --scope project \
      --type string --non-interactive >/dev/null
    echo "登録した項目: $1"
  }
  set_value EXPO_PUBLIC_SUPABASE_URL "https://${SUPABASE_PROJECT_REF}.supabase.co"
  set_value EXPO_PUBLIC_SUPABASE_ANON_KEY "$SUPABASE_ANON_KEY"
  set_value EXPO_PUBLIC_DB_SCHEMA public
}

case "${1:-}" in
  inspect | api | app) "$1" ;;
  *) sed -n '4,6p' "${BASH_SOURCE[0]}" >&2; exit 2 ;;
esac
