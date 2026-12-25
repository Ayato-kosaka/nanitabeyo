# 実行環境の制約（チケット・試験・CI・証拠）

`lead` スキルの補助資料。読み手は、チケットの操作、試験の起動、証拠の公開を行う担当である。必要な節だけを読む。

## 1. GitHub の操作

| 操作 | 可否 | 使う方法 |
| --- | --- | --- |
| REST（`gh api repos/…`、`gh api search/issues`、`gh run …`、`gh workflow run`） | 利用できる | 下のコマンド |
| GraphQL（`gh api graphql`、`gh issue view`、`gh issue list --search`、`gh pr view`、`gh pr create`） | 利用できない（HTTP 403） | 下の REST のコマンドに置き換える |
| `gh issue create --parent`、`gh issue edit --add-sub-issue` | この環境の `gh` 2.89.0 に無い | 下の `sub_issues` への登録 |

```bash
R=repos/Ayato-kosaka/nanitabeyo
gh api -X GET search/issues -f q='repo:Ayato-kosaka/nanitabeyo <語>' -f per_page=50 --jq '.items[]|[.number,.state,.title]|@tsv'   # 検索。クローズ済みと PR を含む
jq -n --arg title '<題名>' --rawfile body <本文> '{title:$title,body:$body}' > new.json && gh api -X POST $R/issues --input new.json --jq '[.id,.number,.html_url]|@tsv'  # 作成。id を次の登録に使う
gh api $R/issues/<親の番号>/sub_issues --paginate --jq '.[]|[.number,.state,.title]|@tsv'   # 子の一覧
gh api -X POST $R/issues/<親の番号>/sub_issues -F sub_issue_id=<子の id>                  # 子を親へ登録する。番号ではなく id を渡す
jq -n --rawfile body <本文> '{body:$body}' > body.json && gh api -X PATCH $R/issues/<番号> --input body.json --jq '.html_url'  # 本文の更新
gh api $R/issues/<子の番号>/parent --jq '.number'                                      # 親の確認
gh api $R/issues/<番号>/comments --paginate --jq '.[]|[.user.login,.created_at,.body]|@tsv'   # コメントの全件
gh api $R/pulls/<番号>/files --paginate --jq '.[]|[.status,.filename]|@tsv'            # PR の変更ファイル
gh api $R/commits/<SHA>/check-runs --paginate --jq '.check_runs[]|[.name,.conclusion]|@tsv'  # CI の結果
gh api -X POST $R/pulls --input pr.json --jq '.html_url'                               # PR の作成（title・head・base・body）
gh api $R/pulls/<番号>/ccr/review_threads                                              # レビューの指摘（この環境の専用の経路）
```

- 本文をファイルから渡す場合は、`-F`（`@` を解釈する）または `--input` を使う。`-f` はファイル名を文字列として送信する。
- 投稿の前に、本文を `node scripts/team/check-public-text.mjs --style <ファイル>` で確認する。投稿と更新の後は、対象を取得し直して内容を確認する。

### bot からのメンション（オーナーへの通知）

自分のアカウントによるメンションは通知されないため、`life-ops` リポジトリの `github-message.yml` を使う。投稿先は、同リポジトリの、作業に関連するチケットとする。本文は公開される。

```bash
gh api -X POST repos/Ayato-kosaka/life-ops/actions/workflows/github-message.yml/dispatches -f ref=main \
  -f 'inputs[issue]=<番号>' -F 'inputs[body]=@<本文>' -f 'inputs[dedupe-key]=<出来事の識別子>'
```

起動の後に、投稿されたことをチケットのコメントで確認する。

## 2. 自動試験の範囲

- 利用者の操作が変わる場合は、`e2e-web`（Playwright）と `e2e-mobile`（Detox）の両方に試験を書く。片方だけとするのは、その環境にだけ存在する機能に限り、理由を PR に書く。
- 実機での確認を依頼するのは、自動化できないもの（外部の認証との往復、OS の許可の表示、操作の感触）に限る。項目ごとに「自動化できない理由」と「合格の条件」を書く。
- 不具合の修正では、修正前のコードで試験が失敗することを確認する。

## 3. `e2e-mobile-test.yml`

| 項目       | 事実                                                                                   |
| ---------- | -------------------------------------------------------------------------------------- |
| 同時実行   | 全ブランチで 1 本。待機は 1 本まで。後から起動すると、待機中の実行が取り消される       |
| 所要時間   | iOS は構築に約 25 分、画面の起動に 1 回約 95 秒。`test_filter` で 1 件に絞ると約 45 分 |
| 夜間の実行 | 19:00 UTC から約 3 時間。この間は待機となる                                            |
| 結果の確認 | `cancelled` でないことを確認してから、実施済みと扱う                                   |

`beforeEach` で一斉に失敗した場合は、`beforeEachFailure.png` を開き、OS の表示が重なっていないかを確認する。

## 4. CI

- bot が追加で push した PR では、CI が `action_required` のまま開始されないことがある。検査が 1 件も表示されない場合は、`gh run rerun <run-id>` で再実行する。
- 実行の一覧を MCP で取得すると、コミットの全文が返り、約 30,000 トークンを消費する。ブランチの進捗は `git log -1 --format='%h %cr %s' origin/<ブランチ>`、実行中のものは `gh run list --status in_progress` で確認する。
- `workflow_dispatch` は、main にある workflow だけが動作する。起動後に実行の番号を記録する。
- 待機には、サーバー側の予約（`send_later`）を使う。`sleep` の背景実行は、環境が休止すると再開しない。

## 5. 証拠の公開

- 画像と動画は、`evidence-collect.yml` で公開するか、`docs/evidence/<子の番号>/` にコミットし、コミットの SHA を含む URL を使う。Actions の成果物は 7〜14 日で消える。

  ```bash
  gh workflow run evidence-collect.yml --ref main -f run_id=<番号> -f artifact_name=<名前> -f source_sha=<撮影したコミット>
  ```

- 投稿した画像が表示されることを確認する。実行環境が画像の記法を変更する場合がある。

  ```bash
  gh api repos/Ayato-kosaka/nanitabeyo/issues/<番号> -H "Accept: application/vnd.github.html+json" --jq .body_html | grep -c "<img"
  ```

- CI の環境では、日本語の書体が無い場合に文字が四角で表示される。撮影後に画像を開いて確認する。
- 基準画面を含む比較画像、通報された投稿の画像、実在の店舗・客が写る画像は公開しない。

## 6. API の確認

開発環境で API を確認する手順は [API_TESTING.md](API_TESTING.md) を使う。`target` は `development` だけとし、確認の後は、成否にかかわらず main の版へ戻す。

## 7. 並行作業

- 担当ごとに `git worktree add <パス> -b <ブランチ> origin/main` でワークツリーを作る。
- 起動の前に、同じ子チケットのブランチと PR が既に存在しないかを確認する。
- push していない変更は、環境が停止すると失われる。担当に、区切りごとの commit と push を指示する。
- 共有の環境では、重い処理（全体の型検査、構築、複数のブラウザー）を同時に 1 件とする。
