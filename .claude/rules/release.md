---
paths:
  - ".github/workflows/**"
  - "app-expo/app.config.ts"
  - "app-expo/eas.json"
  - "app-expo/package.json"
  - "app-expo/plugins/**"
  - "app-expo/metro.config.js"
  - "docs/runbooks/**"
  - "docs/specs/deploy-branches.md"
---

# リリース・ネイティブ・OTA

承認の範囲は `CLAUDE.md` §6、手順は [`gh-nanitabeyo-release`](../skills/gh-nanitabeyo-release/SKILL.md)、デプロイ元のブランチは [docs/specs/deploy-branches.md](../../docs/specs/deploy-branches.md) を正とする。

## EAS Build

1. 実行の前に監査する。ネイティブの差分が無い場合は実行せず、OTA で配信する。差分の対象のパスを、ほかの文書へ書き写さない。

   ```bash
   bash .claude/skills/gh-nanitabeyo-release/scripts/audit-ota-inputs.sh <前回のビルドの SHA> HEAD
   ```

2. 差分がある場合も、**1 回ごとに**オーナーの承認を得る。過去の承認は、再実行と別のブランチには使わない。承認は、オーナー本人が GitHub へ投稿した「ビルドを承認する」旨のコメントの URL で記録し、workflow の `approval_url` に指定する。記録の無い実行は、ビルドの前に停止する。
3. ネイティブの依存を追加する変更は、専用のブランチに分け、OTA で配信するブランチに含めない。`e2e-mobile-test.yml` の録画をオーナーへ示してから、ビルドの承認を得る。

## 承認の依頼に書く項目

次の 6 項目のうち 1 つでも書けない場合は、依頼を送らない。

| 項目 | 内容 |
| --- | --- |
| 操作 | 対象の表・機能・配信先と、実行する内容を日本語 1 行で書く。ファイル名と SHA は括弧に入れる |
| 必要な理由 | どの機能に必要か |
| 行わない場合の影響 | 影響が無い場合は「無し」と書く |
| 失敗した場合の戻し方 | 戻せない場合は「戻せない」と書く |
| データの消失 | 有無と、対象の件数 |
| 確認する資料 | チケット・PR・録画の URL |

## OTA

確認なしに実行してよい。種別「画面の変更」では、オーナーの合格を得たコミットに限る。報告には次の 6 項目を書く。

| 項目 | 内容 |
| --- | --- |
| コミット | 配信したソースの短縮 SHA |
| Update group ID | Expo 側の識別子。コミットの代わりには使えない |
| チャンネル | `preview` または `production` |
| runtimeVersion | 端末のビルドと一致していること |
| 対象 | `android`、`ios` |
| OTA で配信されないもの | ネイティブの差分、アイコンなど。無い場合は「無し」 |

## 本番のリリースと CI

- 順序は DB の追加 → API → 画面とし、削除は最後に行う。未適用の migration がある状態で API を配信しない。
- 事前に対象のコミット・確認結果・戻し方を記録し、実行後に本番で動作を確認する。Actions の成功を、配信・審査・公開の完了と報告しない。
- **課金される外部 API を呼ぶ処理を、CI に追加しない。** workflow の入力とログは公開される。
