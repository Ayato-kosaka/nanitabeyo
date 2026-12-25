# 一般向けの店の詳細を本番へ出す順番

対象は一般向けのアプリと web の店の画面（店の詳細・情報の報告・営業時間）。読者はリリースの担当者。
どのブランチから出すかは [deploy-branches.md](../specs/deploy-branches.md) が正で、ここには書かない。

2026-12-24 のオーナーの承認は、同日に配信した版（下の表の「済」のコミット）だけを対象とする。
**以後の画面の変更を含む 4・5 の配信は、オーナーが見た後に行う**（[CLAUDE.md](../../CLAUDE.md) §6）。店の詳細は、2026-12-25 に差し戻しを受けた画面である。
main には 4・5 の版より後の店の画面の変更が入っているため、main を `web`・`release/X.Y` へ統合する前に、差分で対象の有無を確認する。
画面が変わらない 1〜5 の時期の判断と実行は任されている。
**7 は列を消す戻せない操作なので、任されていない。** 流す前に改めて承認を取る。

```text
1 DB: 住所の列に既定値   ─┐
2 DB: 報告の表を作る     ─┤ 先に DB。逆にすると新しい API が動かない
                         ▼
3 API ──▶ 4 web ──▶ 5 アプリ（同じ日のうちに）
                         │
                         ▼ 数字を 1 週間見てから、別の日に
6 営業時間のデータ ──▶ 7 DB: 古い列を消す（戻せない）
```

| #   | 状況                                           | やること                                                                                                                                                                                        | 順番を守らないと起きること           | 戻し方                                          |
| --- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------ | ----------------------------------------------- |
| 1   | 済（2026-12-24）                               | `20260924T0000_relax_restaurants_address_components.sql` **だけ**を流す                                                                                                                         | 新しい店の登録が全部失敗する         | 既定値を外す                                    |
| 2   | 済（2026-12-24）                               | `20260924T0200_create_restaurant_reports.sql` **だけ**を流す。間の `T0100` は列を消すので**一緒に流さない**                                                                                     | 「この情報が違う」の送信が 500       | 空の表を消す                                    |
| 3   | 済（2026-12-24、main の `b7c42c18`）           | `api-deploy.yml`（`target=production`）。«DB に足りているか» の検査が 1・2 の漏れをここで止める                                                                                                 | 5 の報告のボタンが見えるのに送れない | 前のリビジョンへ 100%                           |
| 4   | 済（2026-12-24、`web` の `0b8afc92`）          | main を PR で `web` へ → `firebase-hosting-deploy.yml`（`target=production`）                                                                                                                   | 6 で古い営業時間の見た目が出る       | 1 つ前の版で出し直す                            |
| 5   | 済（2026-12-24、`release/1.14` の `cf7cfee8`） | main を PR で `release/X.Y` へ → `audit-ota-inputs.sh` で OTA で配れる変更か確かめる → `eas-update.yml`（`channel=production`）                                                                 | —                                    | 1 つ前の版で配り直す                            |
| 6   |                                                | 営業時間のデータを入れる。**本番へ入れるスクリプトがまだ無い**（いまの 2 本は本番を拒否する）ので、できるまで飛ばす。入れると、時間外と分かった店が検索から外れる。前後 1 週間の 0 件率を比べる | —                                    | `source` が `osm` と `official_site` の行を消す |
| 7   | 承認が要る                                     | `20260924T0100_drop_google_derived_columns.sql` を流す。3 の版が出ていないと `db-migrate.yml` が自分で止まる                                                                                    | —                                    | **戻せない。** 急がない                         |

1・2 の流し方。1 本だけ流すときは `from_file` と `to_file` に同じ名前を入れる。
先に `dry_run=true` で、出る一覧が 1 本だけであることと、適用先が `public` であることを見る。

```bash
FILE=20260924T0000_relax_restaurants_address_components.sql
gh workflow run db-migrate.yml --ref main -f target_schema=public \
  -f from_file="$FILE" -f to_file="$FILE" -f dry_run=true -f regenerate_prisma=false
# ログを見て、対象と適用先が正しければ
gh workflow run db-migrate.yml --ref main -f target_schema=public \
  -f from_file="$FILE" -f to_file="$FILE" -f dry_run=false -f regenerate_prisma=false -f confirm_public=true
```

5 まで出たら、届いた報告を見る担当を決める。**この workflow を流すまで、報告は溜まっても誰にも見えない。**

```bash
gh workflow run restaurant-reports-file.yml --ref main -f target=production -f mode=dry-run
gh workflow run restaurant-reports-file.yml --ref main -f target=production -f mode=apply -f confirm_production=true
```

許可ダイアログの文言など、ネイティブの変更は OTA では届かない。別の日に EAS Build が要る（承認も別）。

## 出したあと

- 出した版と main の差は、`release-drift-check.yml` が毎日 1 本の Issue に書く（最初の 1 回は `mode=start` で起動する）
- API のエラーは [error-triage](../../.claude/skills/error-triage/SKILL.md) の手順で、出した当日と翌日に見る
