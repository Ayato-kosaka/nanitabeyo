# リリース運用ポリシー

## 目次

1. 責任範囲
2. 状態モデル
3. Git運用
4. 承認と権限
5. 再開と冪等性
6. 失敗とロールバック
7. 完了条件

## 1. 責任範囲

リリース担当は、範囲確定、branch/PR準備、Release Note、影響調査、実行計画、承認後の自動配信、監視、証跡、引き継ぎを担当する。App Store ConnectとGoogle Play Console上の審査提出、段階公開、公開日時の最終操作は人間が担当する。

binaryのstore uploadは審査提出ではない。EASのsubmission成功、ストア処理完了、審査提出、審査通過、公開を別々の状態として記録する。

## 2. 状態モデル

リリースを次の状態で管理する。

1. `discovered`: source、前release、version、既存artifactを確認済み
2. `prepared`: release branch、統合PR、checksが完了
3. `audited`: 配信マトリクス、OTA分類、順序、復旧策が確定
4. `awaiting-go`: Go/No-Go表を記録し、承認が必要な工程だけオーナーの承認待ち
5. `executing`: 承認済み工程を逐次実行中
6. `awaiting-review`: 自動工程完了、人間の審査提出・公開待ち
7. `complete`: 自動工程と依頼された公開確認が完了
8. `failed`: いずれかの工程が失敗し、後続停止

Release Note issueのRelease Controlコメントへ現在状態、最終確認時刻、証拠URLを残す。

## 3. Git運用

- 新releaseは、前releaseの記録済み完全SHAから作る。
- 新release refの初回作成後、main統合とすべての修正はPR経由にする。
- merge commitで履歴と出典を残す。
- release branchへforce pushしない。
- unsafeな旧release向けバックポートは`cherry-pick -x`を使う。
- version競合以外の競合は停止して再判断する。
- PR merge前にremote base/head SHA、最終tree、checksを再確認する。

## 4. 承認と権限

明確なフルリリース依頼は次を許可する。

- remote状態の読み取り
- 新release refの作成
- Release Note issueの作成・更新
- release差分commitが参照する親なしIssueをRelease Note issueの子Issueに追加
- 統合用branch、PR、checks、merge commit
- auditとGo/No-Go資料作成

次は、exact SHA、対象、順序をGo/No-Go表に記録し、No-Go条件が0件であれば、確認なしに実行してよい（2026-12-24にオーナーが権限を委譲した。範囲の正はCLAUDE.md §6）。実行後に、内容・日時・SHA・戻し方を報告する。

- production DB migration（列・表の追加）
- production API/Web deploy
- production EAS Update

上の配信のうち、次を含むproductionのAPI・Web・EAS Updateは、オーナーが見た後に行う。前回の配信より後の差分で、対象の有無を確認する。

- 種別「画面の変更」
- オーナーから差し戻しを受けた画面の、見た目・構成が変わる修正（種別を問わない）

配信の後の報告でよいのは、見た目・構成が変わらない不具合の修正と、差し戻しを受けていない画面を合意済みの仕様に戻す修正だけとする。

次は、1回ごとにオーナーの承認を得る。

- native production buildとstore upload（EAS Build）
- データが消える・戻せない変更、対象の省略、未確認の外部副作用があるmigration・data operation。production DBへのデータの投入は、手順書に承認の要否の記載がある場合はそれに従い、記載が無い場合と、既存の行の更新・削除を伴う場合は承認を得る
- 新しいサイトの公開、ストアでの公開

工程範囲ごとのSHA、入力、順序、依存関係が変わらなければ、別範囲の準備や承認によって既存承認を無効にしない。先行範囲の実行中にも未承認範囲の監査、PR、文面作成は進めてよいが、production workflowは実行しない。

## 5. 再開と冪等性

再開時は作成やdispatchより先に実状態を照合する。

- branch: remote refとSHA
- issue/PR: open/closed/mergedとhead/base SHA
- GitHub Actions: workflow、event、branch、head SHA、input、conclusion
- EAS: build ID、platform、app version、runtime、gitCommitHash、status
- store submission: platform、build、status
- Cloud Run: image SHA、revision、traffic、health
- Firebase: release/version、URL、smoke result
- EAS Update: update ID、runtime、platform、channel、git commit

checkboxだけを根拠に再実行しない。同じSHAと同じ目的の成功artifactがあれば再利用し、不整合は`unknown`として報告する。

## 6. 失敗とロールバック

失敗時は最初に後続を止め、観測された事実を保存する。自動retryはしない。

- native: build/submissionのどちらが失敗したか分ける。新build番号が必要か確認する。
- API:以前のCloud Run revisionへ戻せるかを提示するが、自動でtrafficを戻さない。
- Web: Firebaseの以前のreleaseへ戻す案を提示するが、自動rollbackしない。
- OTA: runtime、update ID、affected platformを記録し、自動republish/rollbackしない。
- DB: rollback SQLを推測しない。backup、down migration、forward fixのうち承認済み手段だけを使う。

DB migration成功後に後続が失敗した場合、「全体が元に戻った」と表現しない。各systemの現在状態を一覧にする。

## 7. 完了条件

工程ごとの成功条件を満たし、証拠URLまたはIDを記録する。GitHub Actionsのgreenだけでは、外部systemの非同期処理完了を意味しない。

人間の審査が残る場合はreleaseを`awaiting-review`とする。人間から公開完了が報告されるか、読み取り可能なstore状態で確認できた場合だけ該当checkboxを完了にする。
