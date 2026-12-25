# 設定値・権限・プロンプトの変え方と、スプレッドシートからの移行

読者は、アプリの設定値（`config`）・管理用の権限・プロンプトを変える人と、移行を進める担当者。
正は Supabase の表（本番 = `public` / 開発 = `dev`。[開発用の DB を分けた](split-development-database.md)あとは、
開発も別プロジェクトの `public`）で、対象は `config` / `roles` / `permissions` /
`role_permissions` / `user_roles` / `prompt_families` / `prompt_variants` の 7 つ。
**移行が済むまでの正はスプレッドシート**で、済んだかは Cloud Run の `STATIC_MASTER_SOURCE` で分かる（`database` なら済み）。

```text
Supabase の表 ──(5 分以内)──────────────▶ API
  │ 変更は自動で履歴に残る
  └─▶ API が 10 分ごとに config だけを書き出す ──▶ 公開の config.json ──(CDN 最長 1 時間)──▶ 配布済みのアプリ
```

## 値を変える

Supabase の Table Editor で、行をそのまま直す。`updated_at` と `updated_by` は自動で入るので触らない。

- 形の違う値（`TRUE`、前後の空白、数字でないもの）は保存できない。赤いエラーに `config_value_check` と出る
- `config` の `key` と `value` は誰でも読める場所に出る。秘密の値を入れない
- プロンプトは `prompt_variants` に、`variant_number` を 1 つ増やした行を足す。一番大きい番号が使われる
- 権限の 3 表が空のときは、管理用の API が全員に 403 を返す。ログには `PermissionMasterEmpty` が残る
- 急いで止めたいときも同じ。すぐ効かせるなら、保存のあとに Cloud Run のリビジョンを入れ替える

だれが・いつ・何を変えたかを見る。戻すときは `before` の値を書き直す。

```sql
SELECT changed_at, changed_by, table_name, operation, before, after
FROM static_master_changes ORDER BY id DESC LIMIT 50;
```

書き出しが止まっていないかは、API のログの `ConfigPublished` / `ConfigNotPublishable` / `ConfigPublishRefused`
と、DB を読めていないことを知らせる `StaticMasterUnavailable` で分かる。

## 移行する

開発で最後まで通してから、本番で同じことをする。オーナーの承認が要るのは、7 と、4 の下見で「削除」が出たとき
（[権限の範囲](../../CLAUDE.md) §6 の「データが消える変更・戻せない変更」）。

| #   | やること                                                                                                                                                                                                               | 戻し方                                                                                                 |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1   | `20261224T0600_make_static_masters_editable.sql` を流す（[流し方](../../infra/supabase/migrations/README.md)）                                                                                                         | ファイルの冒頭のロールバック                                                                           |
| 2   | API をデプロイする。既定では今までどおり JSON を読む                                                                                                                                                                   | 前のリビジョンへ                                                                                       |
| 3   | スプレッドシートの編集を止める。以後に直した値は移らない                                                                                                                                                               | 編集を再開する                                                                                         |
| 4   | 値を取り込む。先に下見で差分と「書き出し」の日時を確認する（下のコマンド）                                                                                                                                             | 履歴の `before` へ書き直す                                                                             |
| 5   | Cloud Run に `STATIC_MASTER_SOURCE=database` を入れる。`StaticMasterUnavailable` と `PermissionMasterEmpty` が出ず、管理用の権限を持つ人で `GET /tools/dish-categories/popular-with-media` が 200 を返すことを確認する | `gcs` に戻す（書き出しも止まる。**権限も JSON の時点に戻る**ので、移行後に外した人がいないか確認する） |
| 6   | Cloud Run に `STATIC_MASTER_PUBLISH_DIR_PATH` を入れ、定期の呼び出しを作る（下のコマンド）。`config.json` の `meta.environment` が変われば成功                                                                         | 定期の呼び出しを止め、前の JSON を置き直す                                                             |
| 7   | 公開の場所から、config 以外の JSON を消す（下の「終わったら消すもの」）。**承認が要る**                                                                                                                                | スプレッドシートから書き出し直す                                                                       |

4 の取り込み。接続文字列は、本番なら持っている人の手元で入れる（CI のスクリプト実行からは本番へ書けない）。
開発は `db-script-run.yml` でも流せる（`requirements_path` は `scripts/static-master/requirements.txt`）。
CDN は最長 1 時間前の JSON を返す。「書き出し」の日時がスプレッドシートの最後の書き出しより古ければ、時間をおいてやり直す。

```bash
pip install -r scripts/static-master/requirements.txt
read -rs DATABASE_URL && export DATABASE_URL
SOURCE=https://<CDN_PUBLIC_HOST>/<GCS_STATIC_MASTER_DIR_PATH>
python3 scripts/static-master/import_static_master.py --schema dev --source-url "$SOURCE"          # 下見
python3 scripts/static-master/import_static_master.py --schema dev --source-url "$SOURCE" --apply
# 本番は --schema public --allow-public。流す前に接続先を確かめる（<本番の ref> は GitHub の変数 SUPABASE_PROJECT_REF_PRODUCTION）
#   SUPABASE_PROJECT_REF=<本番の ref> bash scripts/assert-db-target.sh --environment production --schema public
# 開発用の DB を分けたあとの開発も --schema public --allow-public（接続先は db-script-run.yml が確かめる）
```

6 の書き出し先。本番と開発は同じ 1 つの JSON を読んできたので、**開発は必ず別のフォルダにする**。
取り違えると API が断る（`ConfigPublishRefused`）。

|      | `STATIC_MASTER_PUBLISH_DIR_PATH`                                | アプリの `EXPO_PUBLIC_GCS_STATIC_MASTER_DIR_PATH`        |
| ---- | --------------------------------------------------------------- | -------------------------------------------------------- |
| 本番 | `GCS_STATIC_MASTER_DIR_PATH` と同じ値（配布済みのアプリが読む） | 変えない                                                 |
| 開発 | `system/static-master/development`                              | `system/static-master/development/`（末尾の `/` が要る） |

書き出しは、定期処理の一覧（`api/src/internal/schedule/scheduled-tasks.ts`、10 分ごと）に含まれている。Cloud Scheduler のジョブは
環境ごとに 1 件で、すべての定期処理を 1 分ごとの呼び出しから実行する。開発環境は `dev-environment-settings.yml` の `schedule` で登録する。
本番は次のコマンドで登録する。

```bash
gcloud scheduler jobs create http production-schedule \
  --location="$TASKS_LOCATION" --schedule="* * * * *" --http-method=POST \
  --uri="$CLOUD_RUN_URL/internal/schedule/run" --attempt-deadline=60s \
  --oidc-service-account-email="$TASKS_INVOKER_SA" --oidc-token-audience="$CLOUD_RUN_URL"
```

API の実行ロールには、公開用のバケットの読み取りと上書きの権限が要る（上書きには `storage.objects.delete` も要る）。
足りなければ書き出しが 403 で失敗し、公開中の JSON は変わらない。

## 終わったら消すもの

いまは `user_roles.json`（個人の ID）を含む 7 つの JSON が、誰でも読める場所に 2 か所ある（書き出しのスクリプトが両方へ書く）。

- 移行前のバケット（Firebase Storage）の `system/dbro/spreadsheets/` の、`config.json` 以外の 6 つ。いまの API もアプリも
  読まないので、**5 を待たずに消せる**。ただしスプレッドシートから書き出すたびに作り直されるので、3 のあとに消す
- 公開用のバケットの `GCS_STATIC_MASTER_DIR_PATH` の下の、`config.json` 以外の 6 つ。**5 が本番で済んだら最初に消す。**
  CDN には最長 1 時間残る。消したあとに `STATIC_MASTER_SOURCE=gcs` へ戻すと、管理用の権限とプロンプトが使えなくなる
- Firebase Storage の `config.json` と、`infra/firebase/storage.rules` の該当の規則。**2025-11-15 より前のコードで作ったアプリ
  （1.1.0 の途中まで）はここから設定値を読む。** その版の利用が無いことをログの `created_app_version` で確認するか、
  `minimum_supported_version` を上げてから消す
- スプレッドシートの書き出しのスクリプト、そのサービスアカウント（`infra/gcp/create_gas_dbro_writer.sh`）と鍵
- `scripts/static-master/`（一度きりの取り込み）と、この「移行する」「終わったら消すもの」の節
