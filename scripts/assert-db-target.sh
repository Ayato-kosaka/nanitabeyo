#!/bin/bash
# «いまの接続文字列が、思っている DB を指しているか» を確かめる。
#
#   DATABASE_URL=... scripts/assert-db-target.sh [--environment development|production|production-readonly] [--schema dev|public]
#
# | 環境変数 | 置き場所（GitHub の Variables。秘密ではない） | 意味 |
# | --- | --- | --- |
# | SUPABASE_PROJECT_REF | 環境（development / production）ごと | その環境が指すべきプロジェクト |
# | SUPABASE_PROJECT_REF_PRODUCTION | リポジトリ共通 | 本番のプロジェクト |
#
# 【設計】開発用の DB を別プロジェクトへ分けると、スキーマ名はどちらも `public` になり、
# «本番かどうか» は接続文字列でしか区別できない。値の貼り間違いを人が見て気づくのは無理なので、
# 接続する前にここで止める。
# - SUPABASE_PROJECT_REF が未設定の間は警告だけ（分ける前の動きを変えない）
# - ただし «開発環境なのに public» は、分けた後にしか正しくなりえない。登録が揃うまで必ず止める
# - 出すのはプロジェクトの印だけ。接続文字列は出さない（このリポジトリのログは公開である）
set -euo pipefail

ENVIRONMENT=""
SCHEMA=""
while [ $# -gt 0 ]; do
  case "$1" in
    --environment) ENVIRONMENT="${2:-}"; shift 2 ;;
    --schema) SCHEMA="${2:-}"; shift 2 ;;
    *) echo "::error::知らない引数です: $1"; exit 2 ;;
  esac
done

die() { echo "::error::$1"; exit 1; }

[ -n "${DATABASE_URL:-}" ] || die "DATABASE_URL が空です。この環境に接続文字列が登録されていません。"

# postgres://<利用者>:<パスワード>@<ホスト>:<ポート>/<DB>?<付帯>
rest="${DATABASE_URL#*://}"
rest="${rest%%\?*}"
host="${rest##*@}"
host="${host%%/*}"
host="${host%%:*}"
user="${rest%@*}"
user="${user%%:*}"

ref=""
if [[ "$host" =~ ^db\.([a-z0-9]+)\.supabase\.(co|com)$ ]]; then
  ref="${BASH_REMATCH[1]}"
elif [[ "$host" == *.pooler.supabase.com && "$user" =~ ^[^.]+\.([a-z0-9]+)$ ]]; then
  ref="${BASH_REMATCH[1]}"
fi
shown="${ref:-（Supabase ではない接続先）}"
expected="${SUPABASE_PROJECT_REF:-}"
production="${SUPABASE_PROJECT_REF_PRODUCTION:-}"
echo "接続先のプロジェクト: $shown / 環境: ${ENVIRONMENT:-指定なし} / スキーマ: ${SCHEMA:-指定なし}"

if [ -n "$expected" ] && [ "$ref" != "$expected" ]; then
  die "接続先が違います。この環境が指すべきプロジェクトは $expected ですが、接続文字列は $shown を指しています。"
fi

if [ "$ENVIRONMENT" = "production" ] && [ -n "$SCHEMA" ] && [ "$SCHEMA" != "public" ]; then
  die "本番環境のスキーマは public だけです（指定: $SCHEMA）。変数 DB_SCHEMA の置き場所を確かめてください。"
fi

# 調査用の環境は、登録が済む前に選ばれると «リポジトリ共通の接続文字列» へ落ちて、書ける権限で繋がる
if [ "$ENVIRONMENT" = "production-readonly" ]; then
  [ -n "$expected" ] || die "環境 production-readonly に SUPABASE_PROJECT_REF がありません。読み取り専用のロールを登録してから使ってください。"
  [ "${user%%.*}" != "postgres" ] || die "production-readonly の接続文字列が postgres ロールです。読み取り専用のロールにしてください。"
fi

if [ "$ENVIRONMENT" = "development" ] && [ "$SCHEMA" = "public" ]; then
  [ -n "$expected" ] && [ -n "$production" ] ||
    die "開発環境で public を触るには、変数 SUPABASE_PROJECT_REF（development）と SUPABASE_PROJECT_REF_PRODUCTION（共通）の登録が要ります。本番と同じ DB かもしれないため止めました。"
  [ "$ref" != "$production" ] || die "開発環境の接続先が本番のプロジェクトです。"
fi

if [ -z "$expected" ]; then
  echo "::warning::変数 SUPABASE_PROJECT_REF が未設定なので、接続先が正しいかは確かめていません。"
else
  echo "✅ 接続先は期待どおりです"
fi
