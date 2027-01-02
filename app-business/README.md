# app-business（店向けの web）

紹介ページ・ログイン・予約台帳・店の設定・客の予約ページ。React Router 8（サーバー無し。紹介ページだけ先に HTML にする）。

## 動かす

| したいこと               | コマンド                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------ |
| 開発                     | `pnpm --filter app-business dev` → `/app/demo`（API もログインも要らないお試しの店） |
| 本番と同じ道順で配る     | `pnpm --filter app-business build && pnpm --filter app-business serve`               |
| 型・単体・直書きの色     | `pnpm --filter app-business typecheck` / `test` / `lint`                             |
| 通し・読み上げ・はみ出し | `pnpm --filter e2e-business test`（先に下の設定で build）                            |
| 6 状態の画像             | `pnpm --filter e2e-business shots` → `e2e-business/shots/`                           |

部品の見本は `/dev/ui`（`VITE_ENABLE_DEV_TOOLS=1` で build したときだけ入る）。通しは build したものを試すので、
**CI と同じ `VITE_SUPABASE_URL=https://pr-check.supabase.co VITE_SUPABASE_ANON_KEY=pr-check VITE_ENABLE_DEV_TOOLS=1` を
付けて build する。** 付けないとログインの欄が出ず、その試験は飛ばされる（接続先は実在しなくてよい）。

## 店舗向けサイトの料金

料金・特典・契約の条件の数値は、リポジトリに置かない。形式は `app/features/lp/pricing.ts` の `pricingSchema` が正である。

| 設定                                            | 表示                                                                                                                                                 |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VITE_SITE_PRICING`（JSON）を渡して build する  | 料金表・特典・シミュレーションを表示する。値に誤りがある場合は、build を止める                                                                       |
| `siteControllerProvisional` が true             | サイトコントローラーありの金額に「（仮）」を付ける。料金を確定した時点で false にする                                                                |
| 渡さない                                        | 料金に関する節・金額・入口を表示しない                                                                                                               |
| 渡さず、`VITE_ENABLE_DEV_TOOLS=1` で build する | URL の `#pricing=<base64url の JSON>` で渡した値を、そのタブだけに表示する。本番の build に入らないことを `scripts/assert-site-build.mjs` が確認する |

提供の準備中の機能は `app/features/lp/site/preparing.ts` の一覧で管理する。提供を開始した機能を一覧から外すと、札と注記が消える。

## 台帳の操作の流れ

```
 画面 ──useSubmit──▶ 端末の列（IndexedDB）──順に──▶ /mutations ──▶ サーバーが裁く
  ▲                      │ 送る前から重ねて見せる                      │
  │                      ▼                                             ▼
  └──useLedgerDay── 端末の写し ◀────────── /changes?since= ◀──────── 台帳（正）
                                                 通らなかった 1 件 → «送れなかった操作» で人に聞く
```

つながっていても必ず列を通る。お試しの店は、右端の «サーバー» を端末の中の `offline/demo` に替えただけ。

## 置き場所

| 場所             | 持つもの                                                              |
| ---------------- | --------------------------------------------------------------------- |
| `app/ui`         | 部品。色はここと `app.css` のトークンだけ                             |
| `app/lib`        | API・ログイン・いまの店と権限・文言・時刻・ログ                       |
| `app/offline`    | 端末の保存と送信。画面から IndexedDB や `/mutations` を直接触らない   |
| `app/shell`      | 枠（移動・上の帯・店の切替・番号の窓・つながっていない帯）            |
| `app/nav`        | 画面の一覧と要る権限の正本                                            |
| `app/features/*` | 2 画面以上で使う業務の部品                                            |
| `app/routes`     | 1 画面 1 ファイル。`ScreenOutline` を返しているものは、まだ中身が無い |

## 画面を 1 つ作る

1. `app/routes/console/...` の仮の画面（`ScreenOutline`）を自分の中身に置き換える。新しい道なら `app/routes.ts` と
   `app/nav/screens.ts` に 1 行ずつ足す（権限を書くと、メニューの出し分けと直リンクの断りが両方付く）
2. 読むのは `useQuery` + `apiFetch(storePath(store.id, "/..."))`、台帳は `useLedgerDay` / `useSubmit`
3. ボタンは `canPress("権限")` が true のときだけ出す。二段階の確認・店長の許しの窓は、API が断ったときに自動で出る
4. `e2e-business/support/screens.ts` に 1 件、`support/store.ts` に口を 1 行足す。3 つの大きさ × 6 状態の試験と画像が付いてくる
