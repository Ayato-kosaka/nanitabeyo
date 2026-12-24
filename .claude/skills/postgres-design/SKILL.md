---
name: postgres-design
description: 表・列・索引・制約・権限・ロックを伴う SQL や migration を書く前と、レビューのときに使う。業務用スキーマの決まりと Postgres の規則を扱う。
---

# DB の設計

## 優先順位（上が勝つ）

1. [CLAUDE.md](../../../CLAUDE.md)「DB を変更するときの規則」と [migrations/README.md](../../../infra/supabase/migrations/README.md)。
   適用は `db-migrate.yml` だけで、**1 本ごとに承認**。DB へ直接 SQL を打たない。`supabase` CLI で migration を作らない。
   本番に当たっていないファイルは、ALTER を積まずに元を直す
2. この SKILL.md
3. [third-party/supabase-postgres/references/](third-party/supabase-postgres/references/)（下の表から該当する 1〜3 本だけ開く）

## 必ず守る

- 主キーは `uuid`。オフラインの端末が先に ID を作るため、連番に変えない（追記だけの記録の表は `bigint identity` でよい）
- 既存の表はスキーマを付けずに書き（`dev` / `public` の両方へ同じファイルを流すため）、業務の表は `booking.` のように必ず付ける
- 新しい表は、同じ migration で RLS を有効にし、権限を全部外してから、要る分だけ `app_api_rw` に付ける
- 監査・台帳のような **追記だけの表は、UPDATE / DELETE の権限を外す**。直すときは打ち消しの行を足す
- 認可に `user_metadata` を使わない（利用者が自分で書き換えられる）
- ビューは作った人の権限で動く。`security_invoker` を付けるか、公開しないスキーマに置く
- `SECURITY DEFINER` の関数は `search_path` を固定し、実行できる役割を絞る
- 外部の呼び出し（決済・連携・メール）をトランザクションの中でしない。送るものは `outbox` に積む
- 何行も押さえるときは、いつも同じ順番で取る。予約に触る処理は `booking.store_sync` の店の行が最初
- 「無ければ足す」は upsert か一意制約で書く。探してから足す、を書かない
- 外部キーの列には索引を付ける。ただし、消さない親・いつも別の列で引く表に «念のため» 足さない
- «1 件しかあってはいけない» は、コードではなく一意制約・除外制約で守る

## 資料と違うところ（このリポジトリの決まりが勝つ）

| 資料の規則                              | こちら                                             | 理由                                                                                         |
| --------------------------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| お金は `numeric`                        | `*_minor bigint`（最小通貨単位の整数）+ `currency` | 決済会社と同じ単位で持ち、丸めを 1 か所にする                                                |
| 利用者ごとの RLS ポリシーを書く         | RLS は有効・**ポリシーは作らない**                 | 業務の表は API だけが触る。端末にはスキーマごと見せない                                      |
| `FORCE ROW LEVEL SECURITY`              | 付けない                                           | API のロールは BYPASSRLS で繋ぐ。ポリシーが無いまま強制すると、所有者の migration まで止まる |
| ロック専用の行を作らず advisory lock    | 予約は `booking.store_sync` の行を `FOR UPDATE`    | その行の番号（`last_seq`）を同じロックで進めるため。番号の要らない排他なら advisory でよい   |
| 制約は `DO $$ … pg_constraint …` で足す | 新しい表なら `CREATE TABLE` の中に書く             | 足す形が要るのは、既に当たった表だけ                                                         |

## どれを開くか

| すること             | 開くもの                                                                                              |
| -------------------- | ----------------------------------------------------------------------------------------------------- |
| 表・列を足す         | `schema-data-types` `schema-constraints` `schema-foreign-key-indexes`                                 |
| 遅い                 | `monitor-explain-analyze` → `query-missing-indexes` `query-composite-indexes` `query-partial-indexes` |
| 一覧を返す API       | `data-pagination` `data-n-plus-one`                                                                   |
| 同時に書く・取り合う | `lock-short-transactions` `lock-deadlock-prevention` `data-upsert`                                    |
| 順番に処理するジョブ | `lock-skip-locked` `lock-advisory`                                                                    |
| 権限・公開範囲       | `security-privileges` `security-rls-basics` `security-rls-performance`                                |

## 書いたら確かめる

```bash
export PGHOST=/tmp PGPORT=55440 PGUSER=postgres
F=infra/supabase/migrations/<直したファイル>
scripts/local-business/db.sh clone my_check    # 先頭から全部の migration を通した DB（使い方はこのファイルの先頭）
PGOPTIONS='-c search_path=dev,extensions' psql -X -q -v ON_ERROR_STOP=1 -d my_check -f "$F"    # 2 回目も通るか
node scripts/assert-migration-schema-scoped.mjs --target-schema dev "$F"
scripts/local-business/db.sh drop my_check
```

- **拒否されるべき書き込みが、本当に拒否されるか**を 1 つは流す（重なる予約・2 回目の請求・追記だけの表の UPDATE）
- 遅さの話は `EXPLAIN (ANALYZE, BUFFERS)` を貼る。件数の少ない手元の DB で «速い» と言わない
