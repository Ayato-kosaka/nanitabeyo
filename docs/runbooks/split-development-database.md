# 開発用の DB を別プロジェクトへ分ける

いま 1 つの Supabase プロジェクトの中に、本番（`public`）と開発（`dev`）が同居している。
開発だけを新しいプロジェクトへ移す手順。**本番の DB には触らない。** 読者は作業する担当者と、
画面の操作をするアカウントの持ち主。

店向けの業務スキーマ（`business` `booking` `payments` `ads` `voice`）は、同居している間は
**どの環境へも流せない**（`scripts/assert-shared-schema-safe.mjs` が止める。理由は同ファイルの冒頭）。
店向けの API を開発環境で動かすには、先にこれを終える。

## 決まっていること（2026-12-24 オーナー）

- 開発用は **無料の組織に置く**。毎月の費用は増やさない。無料枠の上限（DB 500MB・Storage 1GB・
  1 週間使わないと停止・バックアップ無し）の中で使い、データは一部だけを移す（全体で 350MB まで）
- 新しいプロジェクトへ migration を適用すること、GitHub の secret・変数を登録することは任されている
- 旧 `dev` スキーマの削除は、本番と同じ DB への戻せない操作なので、改めて承認を取る

## 手順

**画面** = 管理画面での操作（作業用 PC のブラウザから行う）。鍵の値はチャットにも workflow の入力欄にも書かない。

| #   | 誰   | やること                                                                                                                                                                                                                                                | 戻し方                |
| --- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| 1   | 画面 | Supabase で新しいプロジェクトを作る。**リージョンと Postgres のメジャー版は今と同じ**にする                                                                                                                                                             | プロジェクトを消す    |
| 2   | 画面 | GitHub の Variables（リポジトリ共通）に `SUPABASE_PROJECT_REF_PRODUCTION` = 今のプロジェクト。以後、開発の workflow が本番を指していたら接続前に止まる                                                                                                  | 消す                  |
| 3   | 担当 | 拡張を `extensions` に入れる: `pgcrypto` `citext` `pg_trgm` `postgis` `btree_gist`                                                                                                                                                                      | —                     |
| 4   | 担当 | migration を先頭から全部 `public` へ流す（下のコマンド）                                                                                                                                                                                                | 作り直す              |
| 5   | 担当 | API 用のロールを作り、`authenticated` に一般向けアプリが直接触る 2 表だけを許す（下の SQL とコマンド）                                                                                                                                                  | `DROP ROLE`           |
| 6   | 画面 | ログインの設定を旧から写す: 匿名、メール、Google / Apple、電話、二要素、Site URL、Redirect URLs、メールの文面、SMTP。**自動では引き継がれない**                                                                                                         | —                     |
| 7   | 画面 | Google と Apple の側に、新しいプロジェクトの `/auth/v1/callback` を**足す**（旧は消さない）                                                                                                                                                             | 足した分を消す        |
| 8   | 担当 | `dev-environment-settings.yml` の `test-user` を実行し、e2e 用のユーザーを作成する                                                                                                                                                                                                                | 消す                  |
| 9   | 担当 | 開発用のデータを作る（`scripts/dev-environment/`）。ログの表と `auth.users` の全件は**移さない**（後者には本番の利用者が入っている）                                                                                                                    | 旧 `dev` は残っている |
| 10  | 画面 | GitHub の環境 `development`: secret `POSTGRES_DATABASE_URL` `PRISMA_DATABASE_URL` を差し替え、Variables に `SUPABASE_PROJECT_REF`（新）と `DB_SCHEMA=public` を入れる                                                                                   | 旧の値へ戻す          |
| 11  | 画面 | 環境 `production-readonly` に本番の接続文字列（読むだけのロール）と `SUPABASE_PROJECT_REF`（旧）を入れ、`DB_SNAPSHOT_ENVIRONMENT=production-readonly` にする。**しないと本番の記録が開発の記録に変わる**                                                | 変数を消す            |
| 12  | 担当 | `dev-environment-settings.yml` の `inspect` で現在の値の種類を確認し、`app` を実行する。EAS の環境 `preview` と `development`（本番の値は変更しない）: `EXPO_PUBLIC_SUPABASE_URL` `EXPO_PUBLIC_SUPABASE_ANON_KEY` `EXPO_PUBLIC_DB_SCHEMA=public`。`preview` がどちらを向いているかを先に見る | 旧の値へ戻す          |
| 13  | 担当 | `dev-environment-settings.yml` の `api` を実行する。Cloud Run `api-development`: `DATABASE_URL` `DB_SCHEMA=public` `SUPABASE_URL` `SUPABASE_JWT_SECRET` `SUPABASE_SERVICE_ROLE_KEY`。**入れただけでは切り替わらない**（[理由](secrets-and-env.md)）     | 旧リビジョンへ 100%   |
| 14  | 担当 | `api-deploy.yml` を `development` で流す。**ここで開発の API が切り替わる**                                                                                                                                                                             | 旧リビジョンへ 100%   |
| 15  | 担当 | 開発の web を出し直し、開発用アプリへ OTA を流す。切り替え前のアプリはログインし直しになる                                                                                                                                                              | 旧の値で出し直す      |

順番で守るのは 3 つだけ: **2 を最初に**（接続先の取り違えを先に防ぐ）、**10 の secret と変数は続けて**
（間に workflow を流さない）、**13 → 14**。

手順 4。`target_schema=dev` は «開発の環境» の意味で、流れる先のスキーマは変数 `DB_SCHEMA` が決める。
まだ GitHub の値は旧を指しているので、ここだけは手元から流す。

```bash
export DB_SCHEMA=public
read -rs DATABASE_URL && export DATABASE_URL          # 新しいプロジェクトの接続文字列。画面から写す
bash scripts/assert-db-target.sh --environment development --schema public
bash scripts/apply-migration.sh "$(ls infra/supabase/migrations | sed -n 1p)"
```

手順 5。

```sql
CREATE ROLE api_dev LOGIN BYPASSRLS PASSWORD '<新しく作る>' IN ROLE app_api_rw;
ALTER ROLE api_dev SET search_path = public, extensions;
GRANT USAGE ON SCHEMA public, extensions TO app_api_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_api_rw;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO app_api_rw;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO app_api_rw;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO app_api_rw;
GRANT SELECT, INSERT         ON public.users     TO authenticated;
GRANT SELECT, INSERT, DELETE ON public.reactions TO authenticated;
```

続けて、2 本の migration をもう一度流す（手順 4 と同じ接続のまま）。上の `ON ALL TABLES` は、API のロールに許す操作を
絞った 2 つの表にも、すべての列の更新と削除を許す。もう一度流すと、絞った状態に戻る。

```bash
for f in 20261231T0200_create_dish_review_comments.sql 20261231T0500_create_restaurant_media_stops.sql; do
  bash scripts/apply-migration.sh "$f" "$f"
done
```

手順 9。旧 `dev` は約 2.6GB あり、無料のプロジェクトの上限（500MB）に入らない。定義の中に `dev.` が千行以上
あるため、スキーマごとの複製もしない。表の定義は migration から作り、料理カテゴリの全件と、動作確認に使う地域の
店舗・投稿だけを複製する。件数の照合と容量の上限の確認はスクリプトが行う。

複製元の接続文字列は、手順 10 で差し替えると GitHub から失われる。**手順 10 より前に**、新しい側を
`NEW_DEV_DATABASE_URL` に登録して実行する。差し替えた後に行う場合は、前の側を `OLD_DEV_DATABASE_URL` に登録する。
どちらも、手順 2 の変数と環境 `development` の `SUPABASE_PROJECT_REF`（新）が登録されていないと停止する。

```bash
gh workflow run dev-environment.yml -f operation=copy-check   # 件数と容量の見積もり。書き込みなし
gh workflow run dev-environment.yml -f operation=copy
gh workflow run dev-environment.yml -f operation=store        # 架空の会社 1 社・3 店舗
gh workflow run dev-environment.yml -f operation=logins
```

登録される内容と再実行の条件は [scripts/dev-environment/README.md](../../scripts/dev-environment/README.md)。
設定値・画面の文言などの静的マスタは [static-master.md](static-master.md) の手順で登録する。

## 終わったと言ってよい条件

1. `db-migrate.yml`（`target_schema=dev`、dry run）のログに**新しい**プロジェクトの ref が出る
2. `api-deploy.yml`（development）の «DB に足りているか» の検査が通る
3. e2e-web / e2e-mobile のログインありのテストが通る（匿名・メール・Google・リアクション）
4. `db-instance-snapshot.yml` が**本番**の ref を記録し続けている
5. `dev-environment.yml` の `copy` が、すべての表で件数の一致を示して終わる

旧 `dev` はすぐに消さない。書き込みだけ止めて 2 週間残す。消すのは**本番と同じ DB への戻せない操作**
なので、改めてオーナーの承認を取る。`scripts/reset-schema.sh` は使わない。
