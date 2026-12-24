# 開発用の DB を別プロジェクトへ分ける

いま 1 つの Supabase プロジェクトの中に、本番（`public`）と開発（`dev`）が同居している。
開発だけを新しいプロジェクトへ移す手順。**本番の DB には触らない。** 読者は作業する担当者と、
画面の操作をするアカウントの持ち主。

店向けの業務スキーマ（`business` `booking` `payments` `ads` `voice`）は、同居している間は
**どの環境へも流せない**（`scripts/assert-shared-schema-safe.mjs` が止める。理由は同ファイルの冒頭）。
店向けの API を開発環境で動かすには、先にこれを終える。

## 先に決めてもらうこと（オーナー）

- 新しいプロジェクトを作ってよいか（**毎月の費用が増える**）
- 開発環境を止めてよい日（下の 9〜14。本番は止まらない）
- 空の新しいプロジェクトへ、いまある migration を全部流してよいか（まとめて 1 回の承認）

## 手順

**画面** = アカウントの持ち主が画面で行う。鍵の値はチャットにも workflow の入力欄にも書かない。

| #   | 誰   | やること                                                                                                                                                                                                 | 戻し方                |
| --- | ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| 1   | 画面 | Supabase で新しいプロジェクトを作る。**リージョンと Postgres のメジャー版は今と同じ**にする                                                                                                              | プロジェクトを消す    |
| 2   | 画面 | GitHub の Variables（リポジトリ共通）に `SUPABASE_PROJECT_REF_PRODUCTION` = 今のプロジェクト。以後、開発の workflow が本番を指していたら接続前に止まる                                                   | 消す                  |
| 3   | 担当 | 拡張を `extensions` に入れる: `pgcrypto` `citext` `pg_trgm` `postgis` `btree_gist`                                                                                                                       | —                     |
| 4   | 担当 | migration を先頭から全部 `public` へ流す（下のコマンド）                                                                                                                                                 | 作り直す              |
| 5   | 担当 | API 用のロールを作り、`authenticated` に一般向けアプリが直接触る 2 表だけを許す（下の SQL）                                                                                                              | `DROP ROLE`           |
| 6   | 画面 | ログインの設定を旧から写す: 匿名、メール、Google / Apple、電話、二要素、Site URL、Redirect URLs、メールの文面、SMTP。**自動では引き継がれない**                                                          | —                     |
| 7   | 画面 | Google と Apple の側に、新しいプロジェクトの `/auth/v1/callback` を**足す**（旧は消さない）                                                                                                              | 足した分を消す        |
| 8   | 担当 | e2e 用のユーザーを同じメールとパスワードで作る                                                                                                                                                           | 消す                  |
| 9   | 担当 | 開発への書き込みを止め、データを移す（下のコマンド）。ログの表と `auth.users` の全件は**移さない**（後者には本番の利用者が入っている）                                                                   | 旧 `dev` は残っている |
| 10  | 画面 | GitHub の環境 `development`: secret `POSTGRES_DATABASE_URL` `PRISMA_DATABASE_URL` を差し替え、Variables に `SUPABASE_PROJECT_REF`（新）と `DB_SCHEMA=public` を入れる                                    | 旧の値へ戻す          |
| 11  | 画面 | 環境 `production-readonly` に本番の接続文字列（読むだけのロール）と `SUPABASE_PROJECT_REF`（旧）を入れ、`DB_SNAPSHOT_ENVIRONMENT=production-readonly` にする。**しないと本番の記録が開発の記録に変わる** | 変数を消す            |
| 12  | 画面 | EAS の環境 `development`: `EXPO_PUBLIC_SUPABASE_URL` `EXPO_PUBLIC_SUPABASE_ANON_KEY` `EXPO_PUBLIC_DB_SCHEMA=public`。`preview` がどちらを向いているかを先に見る                                          | 旧の値へ戻す          |
| 13  | 画面 | Cloud Run `api-development`: `DATABASE_URL` `DB_SCHEMA=public` `SUPABASE_URL` `SUPABASE_JWT_SECRET` `SUPABASE_SERVICE_ROLE_KEY`。**入れただけでは切り替わらない**（[理由](secrets-and-env.md)）          | 旧リビジョンへ 100%   |
| 14  | 担当 | `api-deploy.yml` を `development` で流す。**ここで開発の API が切り替わる**                                                                                                                              | 旧リビジョンへ 100%   |
| 15  | 担当 | 開発の web を出し直し、開発用アプリへ OTA を流す。切り替え前のアプリはログインし直しになる                                                                                                               | 旧の値で出し直す      |

順番で守るのは 3 つだけ: **2 を最初に**（取り違えの網を先に張る）、**10 の secret と変数は続けて**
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

手順 9。スキーマごと写さない（定義の中に `dev.` が千行以上ある）。形は migration から作り、データだけを移す。

```bash
pg_dump "$OLD_URL" --data-only --schema=dev \
  --exclude-table-data='dev.*_event_logs' --exclude-table-data='dev.external_api_logs' -f dev_data.sql
sed -E 's/^COPY dev\./COPY public./; s/^(SELECT pg_catalog\.setval\(.)dev\./\1public./' dev_data.sql > public_data.sql
( echo "SET session_replication_role = replica;"; cat public_data.sql ) \
  | psql "$NEW_URL" --single-transaction --set ON_ERROR_STOP=on
psql "$NEW_URL" -c ANALYZE
```

## 終わったと言ってよい条件

1. `db-migrate.yml`（`target_schema=dev`、dry run）のログに**新しい**プロジェクトの ref が出る
2. `api-deploy.yml`（development）の «DB に足りているか» の検査が通る
3. e2e-web / e2e-mobile のログインありのテストが通る（匿名・メール・Google・リアクション）
4. `db-instance-snapshot.yml` が**本番**の ref を記録し続けている
5. 表ごとの行数が旧と一致する（移さないと決めた表を除く）

旧 `dev` はすぐに消さない。書き込みだけ止めて 2 週間残す。消すのは**本番と同じ DB への戻せない操作**
なので、改めてオーナーの承認を取る。`scripts/reset-schema.sh` は使わない。
