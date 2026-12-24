# 模擬の POS（試験用）

店舗の予約台帳と POS の連携（`/v1/partner`）を、本物の POS が無くても通しで確かめるためのアプリ。
卓・注文・会計の画面、台帳の埋め込み、受け取った通知の一覧、障害の再現、適合試験を持つ。データはすべて架空で、メモリーにだけ置く。
起動し直すと、台帳で来店中・会計済みのお客様の伝票を開き直す（注文の中身は戻らない）。

```
 店舗の台帳（別サイト）              模擬の POS
 ┌──────────────┐  PUT /tickets   ┌───────────────┐   画面（ブラウザ）
 │ /v1/partner   │◀────────────────│ server.mjs     │◀──▶ public/
 │               │ 署名つきの通知  │  接続キーと      │
 │               │────────────────▶│  署名の値を持つ  │
 │ /embed/…      │◀── iframe（1 回だけの URL）──────────┘
 └──────────────┘
```

- 台帳のコードを import しない。社外の開発者が `docs/api/partner-pos.openapi.json` だけで作れることの確認を兼ねる
- 接続キーと署名の値は `server.mjs` の中だけに置き、画面へは渡さない
- 台帳と別サイトの枠で試すために、画面は `http://127.0.0.1:5392`、台帳は `http://localhost:…` で開く

## 使い方

```bash
# 手元の台帳（scripts/local-business/api.sh。PARTNER_WEBHOOK_ALLOW_LOCAL=true を付けて起動）へつなぐ
node mock-pos/scripts/connect-local.mjs <api.sh が書き出した JSON のパス>
node mock-pos/server.mjs            # http://127.0.0.1:5392
node mock-pos/scripts/check.mjs     # 起動中の模擬の POS で、適合試験を順に流す（--long で 12 分の試験も）
```

公開の環境では、次を環境変数で渡す。

| 変数                    | 中身                                                    |
| ----------------------- | ------------------------------------------------------- |
| `PORT` / `HOST`         | 待ち受け。既定は 5392 / 全部                            |
| `LEDGER_API_URL`        | 台帳の API の URL                                       |
| `LEDGER_KEY`            | 台帳の「設定 > レジ（POS）」で発行した接続キー          |
| `LEDGER_WEBHOOK_SECRET` | 同じ画面に表示される署名の値                            |
| `LEDGER_OTHER_KEY`      | ほかの店舗の接続キー（適合試験 9 だけが使う。省略可）   |
| `MOCK_POS_PASSWORD`     | 画面の Basic 認証のパスワード。公開の環境では必ず付ける |

通知の送信先は `<この POS の URL>/hook`。
