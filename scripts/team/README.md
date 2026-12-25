# 委譲・検収・通知の検査

`CLAUDE.md` の規則のうち、機械で判定できるものを検査する。統括と担当は手元で、`team-guard.yml` は PR ごとに実行する。追加の依存関係は無い。

```
指示 ─▶ ticket.mjs ─▶ check-brief.mjs ─▶ screen-change.js ──────────▶ assert-pr-body.mjs ─▶ main
        子チケット     委譲票              審査・作成・計測・判定・照合    PR の本文・変更ファイル・受け入れ
                                                    │
                                                    └─▶ check-report.mjs ─▶ notify.mjs ─▶ オーナー
```

| コマンド | 用途 | 実行の時点 |
| --- | --- | --- |
| `ticket.mjs search <語>` | 既存の決定と、同じ内容のチケットの検索（クローズ済みを含む） | 起票と設計の前 |
| `ticket.mjs create --parent <親> --title <題名> --body-file <本文>` | 本文の検査、子チケットの作成、親への登録 | 着手の前 |
| `ticket.mjs check <番号>` ／ `ledger <親>` ／ `close <番号>` | 着手の条件 ／ 指示の台帳と子の照合 ／ クローズの条件 | 着手の前 ／ 受領の後 ／ クローズの前 |
| `check-brief.mjs <委譲票.json> [--print]` | 委譲票の検査。`--print` は、既定値を補った委譲票を表示する | 起動の前 |
| `measure-screen.mjs --url <URL> --surface <画面群> --width 390` | 主要な操作の数、最初の画面の料理の面積、色の付いた面の割合（紹介サイトは最初の画面で 40% 以上）、はみ出し、押す範囲。本番との比較は `--before <URL>`、料理を表示しない画面は `--no-dish <理由>` | 作成中、提出の前 |
| `compare-screens.mjs --name <名前> --before <画像> --reference <画像> --after <画像> --link <URL>` | 比較画像（横に並べた画像と、基準画面ごとに左右を入れ替えた、名称を伏せた 2 枚）、本番との差分の割合、リンク付きの非公開のページ | 作成中 30 分ごと、判定の前 |
| `assert-pr-body.mjs <本文>` | PR の種別・変更ファイル・子チケット・オーナーのコメントの照合、CI への課金 API の追加 | PR の作成の前、CI |
| `check-public-text.mjs [--style] [--allow <種類>] <ファイル>` | 公開する文章の機密と用語 | 投稿の前 |
| `check-public-text.mjs --notice <ファイル>` | オーナーへの連絡の様式、番号の説明、決着済みの事項 | 送信の前 |
| `check-public-text.mjs --diff origin/main` | 差分の追加行と、コミットの文面の機密 | push の前、CI |
| `check-report.mjs <manifest.json>` | 提出資料の網羅・順序・版・再生速度・範囲外の内容・リンク | 提出の前 |
| `notify.mjs --issue <子> --key <識別子> --body-file <本文>` | 検査に合格した本文だけで、`notify-owner.yml` を起動する | オーナーの対応が必要なとき |
| `assert-approval.mjs <URL>` | EAS Build の承認の記録。1 件の記録を 1 回だけ使用できる | CI |
| `assert-instructions.mjs` | 指示書の行数・参照先・廃止した名称・用語・決着済みの事項の対応 | 指示書の改訂時、CI |
| `sync-workflows.mjs [--check]` | 委譲票の検査と原則の本文を、起動スクリプトへ転記する | `lib/brief.mjs`、`CLAUDE.md` §1 の変更時 |

- **機密の語の一覧**は公開しない。手元では `$NB_PRIVATE_DIR/confidential-terms.txt`（1 行 1 語）、CI では secret `CONFIDENTIAL_TERMS` から読む。一覧が無い場合、投稿の前の検査と通知は停止する。公開した後の検査（`--published`）は、警告を 1 回表示し、ほかの項目だけを検査する。
- **オーナー本人のコメント**は、投稿者がオーナーで、GitHub App を経由していないものとする。統括の投稿は同じアカウントを使うが、App を経由するため、受け入れと承認の記録として認めない。
- GitHub の操作は REST だけを使う。この環境では GraphQL を利用できない。
- 画面の計測と比較は、環境にある `playwright-core` を使う。見つからない場合は `PLAYWRIGHT_FROM`（読み込めるファイルのパス）と `CHROMIUM_PATH` を指定する。
- 試験: `node --test scripts/team/__tests__/*.test.mjs`

## 委譲票の項目

「既定」は `check-brief.mjs` が補う項目である。変更する場合だけ記入する。

| 項目 | 画面の変更 | 画面の修正 | 機能・データ | 不具合 | 資料 | 運用 |
| --- | :-: | :-: | :-: | :-: | :-: | :-: |
| `kind`（種別の名称）、`issue`、`goal`、`acceptance.behavior` | 必須 | 必須 | 必須 | 必須 | 必須 | 必須 |
| `parent`、`owner_text`（`id`・`text`）、`narrowing` | 必須 | 任意 | 必須 | 任意 | 必須 | 任意 |
| `prior_decisions.tickets`・`drive`（検索した語、見つかった決定、非公開の依頼の一覧との照合の結果） | 必須 | 任意 | 必須 | 任意 | 必須 | 任意 |
| `workdir`（担当だけが使うワークツリー） | 必須 | 必須 | 必須 | 必須 | 任意 | 任意 |
| `surface`、`screens`、`baseline.commit`・`images` | 必須 | 必須 | — | — | — | — |
| `reference_images`、`reference_links`（参考にした画面の URL。画像を指定した場合は必須） | 必須 | 任意 | — | — | — | — |
| `basis`（根拠のチケットの番号） | — | 必須 | — | — | — | — |
| `stage`（`sample`・`rollout`）、`keep`（3 件以上）、`acceptance.appearance`・`display` | 必須 | 既定 | — | — | — | — |
| `approved_sample.image`・`record`（オーナー本人の合格のコメントの URL） | `rollout` で必須 | — | — | — | — | — |
| `keep`、`data_flow`（`item`・`input`・`store`・`display`） | — | — | 必須 | — | — | — |
| `reproduction`、`environment`（証拠を取得する環境） | — | — | — | 必須 | — | — |
| `report`（`purpose`・`reader`・`scope`・`exclude`・`order`・`screens`・`feedback_ids`） | — | — | — | — | 必須 | — |
| `role`、`principles`、`read`、`judge`、`deliverables`、`out_of_scope` | 既定 | 既定 | 既定 | 既定 | 既定 | 既定 |
| `persona`（操作の確認で想定する利用者） | 既定 | — | — | — | — | — |

`surface` は `consumer`（一般向けアプリ）、`business`（店舗管理画面）、`analytics`（分析）、`site`（紹介サイト）のいずれかとする。新しい画面では、`baseline.images` の代わりに `baseline.none_reason` を書く。種別「画面の変更」の `reference_images` は、分析と新しい画面では 3 枚以上、紹介サイトでは幅 390 と 1440 で 3 枚ずつ、ほかは 1 枚以上とする。受け入れ条件に「公開できる水準」など、確認する方法の無い文を書かない。

## 提出資料の `manifest.json`

| 項目 | 内容 |
| --- | --- |
| `kind` | `受け入れ資料`・`比較のページ`・`仕様書`・`決裁資料` |
| `report` | 資料の HTML。`manifest.json` からの相対パス |
| `surface`、`commit` | 画面群（受け入れ資料）、提出する版のコミット |
| `screens` | `[{ id, name, omit }]`。`id` は `catalog/screens.json` または `app-business/app/routes.ts` の画面。掲載しない場合は `omit` に理由を書く |
| `partial` | 一部の画面だけを対象とする場合の理由。書いた場合は、全画面との照合を行わない |
| `scenes` | `[{ flow, video, commit, caption, source_seconds }]`。`flow` は `lib/report.mjs` の `FLOWS` の区分とし、業務の流れの順に並べる |
| `feedback` | `[{ id, unresolved }]`。未対応の場合は `unresolved` に理由を書く |
| `reference_links` | 参考にした画面の URL（比較のページ） |

判定の後に、資料と同じ場所に `<資料のファイル名>.verdict.json` を置く。比較のページは `{"design_judge": "<子の番号>-<回数> 合格"}`、そのほかは `{"report_reader": "提出可"}` とする。
