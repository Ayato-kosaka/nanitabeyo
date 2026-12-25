---
name: evidence-video
description: >-
  nanitabeyo の一般向けアプリの、操作の録画とスクリーンショットを撮影するときに使う。方法は 2 つある。
  (A) 簡易 = ローカルで expo の web 版を構築し、認証・API・地図を模擬した Playwright で録画する
  （数分。Android 相当・iOS 相当 = WebKit の設定付き）。
  (B) 実機相当 = e2e-mobile の CI を record_videos 付きで起動し、Android エミュレーター・iOS シミュレーターの
  Detox の動画を成果物から取得する（キャッシュがある場合、Android 約 6 分・iOS 約 15 分）。
  「動画で見せて」「エビデンスください」「スクショで確認したい」「iOS/Android での見た目を確かめたい」
  「デザイン修正を目視確認して」で開く。店舗管理画面の撮影には e2e-business、複数の録画をまとめた提出資料には
  acceptance-report を使う。
---

# 録画とスクリーンショットの撮影

目的に応じて、次のどちらかを選ぶ。複数の画面をまとめた資料と、説明の付いた操作動画は、[acceptance-report](../acceptance-report/SKILL.md) §4 のコマンド（`e2e-business/materials`）で作成する。トークンの節約の規則は、同じスキルの §10 に従う。

| | A. 簡易 | B. 実機相当（Detox・CI） |
| --- | --- | --- |
| 所要時間 | 数分 | キャッシュがある場合は Android 約 6 分・iOS 約 15 分。無い場合は 11〜16 分を加算 |
| 方法 | ローカルの web 版 + Playwright | Android エミュレーター・iOS シミュレーター + Detox |
| データ | 認証・API・地図は**模擬** | 実際の開発環境（実際の API） |
| 確認できる内容 | 画面・デザイン・画面の移動 | 左に加えて、OS の許可の表示・ATT などネイティブの部分 |
| 端末 | Chromium（標準・Pixel 7 相当）と WebKit（iPhone 14 相当） | Android・iOS の仮想端末 |

デザイン・文言・配置・操作の流れの確認には A を使う。OS の表示、プッシュ通知、共有、ネイティブの移動の滑らかさ、`flex: 1` の高さ、地図の表示は B を使う。**A の動画を「実機で確認した」と説明しない。**

## B. 実機相当の手順

1. `e2e-mobile-test.yml` が実行中または待機中でないことを確認する。同時実行の枠は全ブランチで 1 本、待機は 1 本であり、後から起動した実行により、待機中の実行が取り消される。
2. `workflow_dispatch` で起動する。
   - `record_videos: true` とする（全試験の動画が残る）。
   - `test_filter` に、撮影する操作の spec の名前（例: `onboarding`）を指定する。`scope` は既定の `tier1-2` のままとする。両者は AND で適用されるため、`tier1` に対象外の spec 名を指定すると 0 件になる。端末は `platform` で限定できる。
   - 構築の結果はキャッシュされる。app-expo・shared・lockfile が前回と同じ場合、Gradle 11 分・xcodebuild 16 分を省略する。
3. 実行の結論が `cancelled` でないことを確認する。取り消された実行は、撮影していない。
4. 完了後、成果物 `detox-report-android`・`detox-report-ios` を取得する。`artifacts/` に、試験ごとの `test.mp4` がある。必要な分だけを `SendUserFile` で送る。

- iOS は、全件かつ `test_filter` 無しの場合だけ 2 分割で実行され、成果物の名前が `detox-report-ios-1-of-2`・`detox-report-ios-2-of-2` となる（[#2001](https://github.com/Ayato-kosaka/nanitabeyo/issues/2001)）。
- この方法は GitHub Actions だけを使用し、EAS Build の枠を消費しない。承認なしに実行してよい。
- スクリーンショットは、録画の有無にかかわらず保存される。

### 失敗した場合の確認

`Waited for the root of the view hierarchy to have window focus and not request layout` で失敗した場合は、最初に `beforeEachFailure.png` を開く。アプリではなく、Android のシステムの表示（「Pixel Launcher」の停止など）が前面にある場合がある。次の 3 点に当てはまる場合は、コードを変更せずに 1 回だけ再実行する。

- 失敗が `beforeEach`（アプリの起動）で発生している
- 同じエラーが、無関係な試験にも同時に発生している
- Detox の再試行で、失敗の件数が減少している

### CI の動画に記録されない表示

- CI のエミュレーターは `disable-animations: true` で動作し、アプリは動きを抑制する設定として扱う。紙吹雪などの演出は表示されない。演出の録画は A または手元の実機で行う。CI で演出を有効にすると、繰り返しの動作により Detox の同期が完了せず、全試験が停止する。
- `DETOX_RECORD_VIDEOS` は、Detox 自身がコマンドの引数と同じ優先度で解釈する環境変数である。値は `none`・`failing`・`all` だけを使う。ほかの値（`1` など）ではエラーにならず、動画が保存されない。`.detoxrc.js` の側で `process.env` により切り替えない。

## A. 簡易の手順

認証・API・地図は、すべて模擬である。表示されるのは画面と移動であり、実際のデータではないことを、送信時の説明に必ず書く。

```
1. scripts/build-and-serve.sh start … 仮の .env の生成 → SPA で expo export → :8788 で配信（約 2 分）
2. scripts/record.mjs               … 模擬の応答を設定した Playwright で操作し、録画（webm。約 1 分）
3. 1.5 倍速の mp4 に変換             … acceptance-report §4 のコマンド
4. SendUserFile                     … 説明に「コミット」「確認できる内容」「模擬のデータであること」を書く
5. scripts/build-and-serve.sh stop  … サーバーの停止、dist-local と .env の削除
```

### 1. 構築と配信

```bash
bash .claude/skills/evidence-video/scripts/build-and-serve.sh start
# 配信先: http://localhost:8788。終了時に必ず実行する:
bash .claude/skills/evidence-video/scripts/build-and-serve.sh stop
```

- app-expo に、仮の値の `.env` を生成する。`Env.ts` の必須の項目が無いと構築できないためである。`.env` はコミットしない。
- `app.config.ts` の `web.output` を、一時的に `"static"` から `"single"` へ切り替える。`static` では、出力の途中で `Constants.expoConfig.extra` が空となり、`supabaseUrl is required.` で失敗する。切り替えはスクリプトの終了時に元へ戻る。
- `/ja-JP/search` のような URL に対応するため、`serve-spa.mjs` で配信する。`python -m http.server` は 404 を返す。
- 終了後に `git status` を確認する。`app.config.ts` の差分が残っている場合は、`git checkout -- app-expo/app.config.ts` で戻す。

### 2. 録画

```bash
env -u PLAYWRIGHT_BROWSERS_PATH node .claude/skills/evidence-video/scripts/record.mjs
```

- `e2e-web/` で `pnpm install` を済ませておく（`@playwright/test` を e2e-web から読み込むため）。
- `PLAYWRIGHT_BROWSERS_PATH` を外すのは、既定の Chromium とリポジトリの Playwright の版が一致しない場合があるためである。一致しない場合は、`env -u PLAYWRIGHT_BROWSERS_PATH npx playwright install chromium-headless-shell` で導入するか、既存の実行ファイルを `executablePath` で指定する（`harness.mjs` の `resolveExecutablePath()`）。
- `record.mjs` は雛形である。`installMocks` と `MAPS_STUB` は共通のまま使い、操作の部分だけを変更する。静止画だけが必要な場合は、`recordVideo` を外して `page.screenshot()` を使う。
- 端末は `PRESETS` で選ぶ。`default`（標準の Chromium）、`android`（Pixel 7 相当）、`ios`（iPhone 14 + WebKit）。`ios` は、初回だけ `env -u PLAYWRIGHT_BROWSERS_PATH ./node_modules/.bin/playwright install webkit` と `… install-deps webkit` を e2e-web で実行する。
- `ffmpeg` が無い場合は、`apt-get install -y ffmpeg` で導入する。

### 3. 同じ画面を繰り返し撮影する場合

`scenarios/` を使う。模擬の応答・ブラウザーの起動・保存先は `harness.mjs` にあり、操作だけを書く。`e2e-web/` から実行する。

```bash
# 設定の画面
EVIDENCE_NAME=set01-haptics EVIDENCE_TARGET_TESTID=settings-haptics-toggle EVIDENCE_TOGGLE=1 \
node .claude/skills/evidence-video/scenarios/settings.mjs

# 料理の提案の画面
EVIDENCE_NAME=issue1212 node .claude/skills/evidence-video/scenarios/topics.mjs

# 取得の失敗 → 再試行 → 回復
EVIDENCE_NAME=rel03 EVIDENCE_FAIL_TIMES=2 node .claude/skills/evidence-video/scenarios/topics.mjs
```

- 出力先は `EVIDENCE_OUT`（既定は `/tmp/claude-artifacts/evidence`。`claude-worker.yml` の成果物の収集先と同じ）。
- `settings.mjs` は、対象の `testID` が見つからない場合に `<name>.md` へその旨を記録して終了する。撮影の後に、この記録の有無を確認する。

## 模擬の内容

| 対象 | 模擬の方法 | 理由 |
| --- | --- | --- |
| Supabase の認証 | `/auth/v1/**` に、仮の JWT を含むセッションの JSON を返す | 認証が成立しないと、画面が表示されない |
| backend の API | `{ success: true, data: … }` の形で返す。空の場合も同じ形とする | 配列だけを返すと `useAPICall` が `invalid_response` と判定し、画面がエラーの表示になる |
| Google Maps | `window.google.maps` の最小の代替と、`window.initMap()` の呼び出し | `initMap` が呼ばれるまで、読み込み中の表示が続く |
| その他の外部 | `{"data": []}` を返す。スクリプトの URL には、`contentType` を合わせた応答を返す | JSON をスクリプトとして実行すると、構文エラーになる |

## 撮影で注意する画面

- 目的の URL（`/ja-JP/search` など）を直接開く。`/` から開くと、最初のタブが異なる場合がある。
- 検索の案内の表示は、localStorage の `search_tutorial_seen_v1` で制御する。未読の状態は設定なし、既読の状態は `"true"` を `addInitScript` で設定する。料理の提案の画面には別の案内があり、`harness.mjs` の `dismissTutorial()` で閉じる。
- 料理の提案の画面は、`searchParams`（JSON）を URL で渡し、かつ `v1/dish-categories/recommendations` の応答を設定した場合だけ表示される。`topics.mjs` に両方の設定がある。
- 位置情報・通知の許可の画面は、ヘッドレスのブラウザーでは表示されない。`navigator.geolocation.getCurrentPosition = () => {}` を `addInitScript` で設定すると、許可を求めている状態を再現できる。許可済みの状態は、`permissions: ["geolocation"]` と `geolocation` を設定する。
- 動きのある表示は、実際の時間で待つ。初回の案内の文は約 0.4 秒、解決の場面は矢印を押した後の 0.3 秒で表示されるため、押した後に `waitForTimeout(1200)` を置く。

## 書体の確認

GitHub Actions の実行環境には、日本語・中国語・韓国語・アラビア語・ヒンディー語の書体が無く、文字が四角で表示される。手元で正常に表示されることは、CI で表示されることの根拠にならない。

- `scenarios/harness.mjs` の `record({ langs: ["ja", "ar"] })` に、画面に表示する言語を指定する（既定は `["ja"]`）。書体が無い場合は、撮影の前に失敗する。
- `claude-worker.yml` は、`fonts-noto-cjk`・`fonts-noto-core`・`fonts-noto-color-emoji` を導入する。ほかの環境では、`sudo apt-get install -y fonts-noto-cjk fonts-noto-core && fc-cache -f` を実行する。

**撮影の後に、画像を Read ツールで開いて確認する。** ファイルの保存と HTTP 200 は、内容を確認した根拠にならない。

## PR への掲載

チャットへの送信だけでは、PR の読み手が確認できない。証拠は `evidence-collect.yml` で公開し、PR の本文に画像として掲載する。

```bash
gh workflow run evidence-collect.yml --ref main \
  -f run_id=<撮影した実行の番号> \
  -f artifact_name=<成果物の名前> \
  -f source_sha=<撮影したコミットの SHA>
# 完了後、manifest.json の images[].url・videos[].url を PR の本文に記載する
```

掲載の後に、[lead/OPERATIONS.md](../lead/OPERATIONS.md) §5 のコマンドで、表示される画像の数が期待と一致することを確認する。実行環境が画像の記法を変更する場合は、Markdown・HTML・URL のいずれの形でも表示されないため、`claude-worker.yml`（`access=observe`）に投稿を依頼し、同じ方法で確認する。

## 禁止事項

- `.env`（仮の値を含む）・`dist-local/`・`app.config.ts` の `output` の変更をコミットに含めない。
- 模擬の環境で撮影した動画を、実際の API での動作の確認として示さない。
- サーバーの停止に `pkill -f` を使わない（自分のコマンドも対象になるため）。`build-and-serve.sh stop` を使う。
