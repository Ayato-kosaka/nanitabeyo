# 店の機能を本番へ出す順番

2 つの便がある（API を前の版へ戻すときの手順は C）。**A** は一般向けアプリと web の店の画面（店詳細・情報の報告・営業時間）、
**B** は店向けの web（`app-business`）を初めて出すとき。読者はリリースの担当者。
どのブランチから出すかは [deploy-branches.md](../specs/deploy-branches.md) が正で、ここには書かない。

**この文書は、公開の決定後に実行する順序である。** 店の機能を本番へ出す時期はオーナーが決める。
この文書を根拠に、適用を提案しない。承認の範囲は [CLAUDE.md](../../CLAUDE.md) §6 を正とする。
A1〜A5 の実施状況は [release-restaurant-detail.md](release-restaurant-detail.md) に書く。画面の変更を含む A4・A5・B8 は、オーナーが見た後に行う。

| 区分     | 意味                                                                                                                                                                                                                 |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **承認** | 1 回ごとにオーナーの承認を得る。前の承認は使わない。対象は、CLAUDE.md §6 の「承認」の操作と、本番へのデータの投入（[release-policy.md](../../.claude/skills/gh-nanitabeyo-release/references/release-policy.md) §4） |
| **画面** | アカウントの持ち主が画面で操作する                                                                                                                                                                                   |
| （空欄） | 担当者が進める                                                                                                                                                                                                       |

## A. 一般向けの店の画面

```text
A1 DB: 住所の列に既定値   ─┐
A2 DB: 報告の表を作る     ─┤ 先に DB。逆にすると新しい API が動かない
                          ▼
A3 API ──▶ A4 web ──▶ A5 アプリ（同じ日のうちに）
                          │
                          ▼ 数字を 1 週間見てから、別の日に
A6 営業時間のデータ ──▶ A7 DB: 古い列を消す（戻せない）
```

| #   | 区分     | やること                                                                                                                                                                                | 先にやらないと起きること              | 戻し方                                          |
| --- | -------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- | ----------------------------------------------- |
| A1  |          | **適用済み。** `20260924T0000_relax_restaurants_address_components.sql` **だけ**を流す                                                                                                  | 新しい店の登録が全部失敗する          | 既定値を外す                                    |
| A2  |          | **適用済み。** `20260924T0200_create_restaurant_reports.sql` **だけ**を流す。間の `T0100` は列を消すので**一緒に流さない**                                                              | 「この情報が違う」の送信が 500        | 空の表を消す                                    |
| A3  |          | `api-deploy.yml`（`target=production`）。«DB に足りているか» の検査が A1・A2 の漏れをここで止める                                                                                       | A5 の報告のボタンが見えるのに送れない | 前のリビジョンへ 100%（写真があれば C が先）    |
| A4  |          | main を PR で `web` へ → `firebase-hosting-deploy.yml`（`target=production`）                                                                                                           | A6 で古い営業時間の見た目が出る       | 1 つ前の版で出し直す                            |
| A5  |          | main を PR で `release/X.Y` へ → `audit-ota-inputs.sh` で配れる変更か確かめる → `eas-update.yml`（`channel=production`）                                                                | —                                     | 1 つ前の版で配り直す                            |
| A6  | **承認** | 営業時間のデータを入れる。**入れる道具がまだ無い**（いまの 2 本は本番を拒否する）。できるまでこの段は飛ばす。入れると、時間外と分かった店が検索から外れる。前後 1 週間の 0 件率を比べる | —                                     | `source` が `osm` と `official_site` の行を消す |
| A7  | **承認** | `20260924T0100_drop_google_derived_columns.sql` を流す。`db-migrate.yml` は、A3 の版が出ていないと自分で止まる                                                                          | —                                     | **戻せない。** 急がない                         |

店向けのコード（`app-business` と業務の表）を main に入れたあとで A3 を出すなら、一般向けの表へ足す
`20261231T0000`〜`T0500`、`20261224T0050`・`20261224T0100` と、設定値の表へ足す `20261224T0600` も、この順で A3 より前に要る
（足りなければ A3 の検査が止める。順序の理由は下の「B8. 本番の適用の順序」）。
いずれも既存のデータを消さない変更であり、承認を求めない。dry run で対象を確認し、1 本ずつ適用して報告する。
`20261224T0600` を流しても、値の読み先は変わらない（[static-master.md](./static-master.md)）。
業務の表そのものは無くても、一般向けの API は出せる。

本番への migration の流し方。1 本ずつ流し、`from_file` と `to_file` に同じ名前を入れる。
先に `dry_run=true` で、出る一覧が 1 本だけであることと、接続先が本番であることを見る。

```bash
FILE=20261224T0050_extend_restaurant_master.sql
gh workflow run db-migrate.yml --ref main -f target_schema=public \
  -f from_file="$FILE" -f to_file="$FILE" -f dry_run=true -f regenerate_prisma=false
# ログで、対象が 1 本だけであることと適用先を確認した後に
gh workflow run db-migrate.yml --ref main -f target_schema=public \
  -f from_file="$FILE" -f to_file="$FILE" -f dry_run=false -f regenerate_prisma=false -f confirm_public=true
```

A5 まで出たら、届いた報告を見に行く係を決める。**この workflow を流すまで、報告は溜まっても誰にも見えない。**

```bash
gh workflow run restaurant-reports-file.yml --ref main -f target=production -f mode=dry-run
gh workflow run restaurant-reports-file.yml --ref main -f target=production -f mode=apply -f confirm_production=true
```

別の便になるもの: 許可の窓の日本語など、ネイティブの変更は EAS Build が要る（**承認**）。

## B. 店向けの web を初めて出すとき

開発環境に 1 度出して触ってもらってから、本番を考える。
業務の表が要るので、先に [開発用の DB を分ける](split-development-database.md)。

| #   | 区分     | やること                                                                                                                                                                                                                                                                                                                        |
| --- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| B1  | **承認** | 開発用のサイトを公開してよいか（URL を知っていれば誰でも開ける。中身はログインの内側か見本データだけで、検索には載せない）                                                                                                                                                                                                      |
| B2  | **画面** | Firebase Hosting にサイト `nanitabeyo-business-dev` を作る                                                                                                                                                                                                                                                                      |
| B3  | **画面** | Supabase → Authentication → Redirect URLs に、そのサイトの `/auth/callback` を足す                                                                                                                                                                                                                                              |
| B4  |          | 業務の表を開発の DB へ（`20261224T0000` から `20261231T1100` まで。dry run で対象を確認し、名前の順に 1 本ずつ適用して報告する）→ 下の「開発の DB の旧い表をそろえる」→ `business-web-deploy.yml`（`development`）                                                                                                              |
| B5  |          | iPad の実機で、予約を入れる → 動かす → 来店 → 退店 → 電波を切って同じことをする、まで通す                                                                                                                                                                                                                                       |
| B6  | **承認** | 本番のサイト名とドメイン、公開する日                                                                                                                                                                                                                                                                                            |
| B7  | **画面** | 本番のサイトを作る。GitHub の環境 `production` の Variables に `BUSINESS_HOSTING_SITE`（独自ドメインを付けたら `BUSINESS_WEB_URL` も）。B3 と同じ登録を本番のログインの設定へ。紹介サイトに料金を表示する場合は、`SITE_PRICING`（形は `app-business/app/features/lp/pricing.ts`）も登録する。未登録の場合、料金の節を表示しない |
| B8  |          | B6 の決定の後に、業務の表を本番の DB へ（B4 と同じ方法で 1 本ずつ適用して報告する。承認を求めない。**先に `20261231T0000`〜`T0500` を流す**）→ `api-deploy.yml`（`production`）→ `business-web-deploy.yml`（`production`）。出した直後に、配信の決まりと `@smoke` の通しが本物の URL へ走る。API を戻すときは C が先            |

### B4. 開発の DB の旧い表をそろえる

開発の DB には、2026-12-24 に適用した旧い形の表がある。`20261231T1200` は、旧い表・列を削除し、新しい形にそろえる。

1. **承認** `db-script-run.yml` で `scripts/db-checks/count_alignment_targets.py --schema public` を実行し、削除の対象と件数、dry run の結果をオーナーに示して承認を得る
2. `api-deploy.yml` を `target=development`・`allow_schema_behind=true` で実行する。新しい API が必要とする列は 3 で作るため、
   指定しない場合は、デプロイの前の検査が列の不足で停止する。3 を先に実行することもできない（削除する列を使う API が動作しているため）
3. 直後に `20261231T1200` を流す。2 から 3 までの間、開発環境では、店舗のメニュー・SNS・返信に加えて、
   一般向けの店舗の提案と検索も失敗する（投稿を表示する条件が、品目の新しい列を参照するため）
4. 適用のログの `NOTICE` で、移した件数と削除した件数を確認し、[見本データ](../../scripts/dev-environment/README.md)を登録し直す
5. `scripts/db-checks/assert_store_content.py` を `db-script-run.yml` で実行し、違反が 0 件であることを確認する

### B8. 本番の適用の順序

`20261231T0100`（`dishes` の索引）を、`20261224T0100` より先に流す。逆の順序では、索引を作る間、`dishes` への書き込みが止まる。
`20261231T1200` は開発の DB だけのためのファイルである。本番で流した場合は、何も変更しない。

B8 で `20261224T0000` を流した後に、`20261231T0200` と `20261231T0500` をもう一度 1 本ずつ流す。`20261224T0000` が作るロール
`app_api_rw` には、先に作った 2 つの表（レビューへのコメント、掲載停止の記録）の権限が無く、もう一度流すと付く。

`20261231T0700_create_outbound_updates.sql` は、B4・B8 とも `api-deploy.yml` より先に適用する。この表が無い DB で API を動かすと、
外部の予約サイトからの変更の通知が 500 になり、店舗の変更がサイトへ送られない。

ほかの会社の画面に台帳を埋め込むときは、環境の変数 `BUSINESS_EMBED_ANCESTORS` に親ページのオリジンを入れて
`business-web-deploy.yml` を流し直す。未設定なら、どこにも埋め込めない。

## C. 店舗が登録した写真があるときに、API を前の版へ戻す

`dish_media.owner_store_id` を参照しない版（[#2247](https://github.com/Ayato-kosaka/nanitabeyo/issues/2247) より前）は、
店舗が登録した写真を、外部から取り込んだ写真として扱う。非公開の料理や、掲載期間の外の料理の写真も表示される。
そのため、**API の通信を前の版へ切り替える前に**、店舗の写真を一般向けの表示から外す。

1. **画面** «外す SQL» を、Supabase の SQL Editor で実行する
2. API の通信を前の版へ切り替える
3. **画面** «外す SQL» をもう一度実行する（1 と 2 の間に登録された写真を外す。何度実行しても結果は変わらない）
4. 新しい版へ戻すときは、API の通信を新しい版へ切り替える
5. **画面** 切り替えの直後に «復元する SQL» を実行する。4 より先に実行すると、前の版が写真を表示する。
   実行するまでの間に店舗が料理の写真を変更すると、変更前の写真がその料理から外れる

削除日時の `2000-01-01T00:00:00Z` は、この手順で外した写真の記録である。`now()` を使うと、運営が掲載を停止した写真や
店舗が外した写真と区別できず、復元のときに再び掲載される。どちらの SQL も、行と画像を削除しない。

<!-- sql:hide-store-photos -->

```sql
-- 外す SQL
UPDATE public.dish_media
SET deleted_at = '2000-01-01T00:00:00Z', updated_at = now(), lock_no = lock_no + 1
WHERE owner_store_id IS NOT NULL AND deleted_at IS NULL;
```

<!-- sql:restore-store-photos -->

```sql
-- 復元する SQL
UPDATE public.dish_media
SET deleted_at = NULL, updated_at = now(), lock_no = lock_no + 1
WHERE owner_store_id IS NOT NULL AND deleted_at = '2000-01-01T00:00:00Z';
```

## 出したあと

- 出した版と main の差は、`release-drift-check.yml` が毎日 1 本の Issue に書く（最初の 1 回は `mode=start` で起動する）
- API のエラーは [error-triage](../../.claude/skills/error-triage/SKILL.md) の手順で、出した当日と翌日に見る
