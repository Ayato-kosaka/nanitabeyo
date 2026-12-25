---
name: postgres-design
description: nanitabeyo の表・列・索引・制約・権限・ロックを伴う SQL や migration を書く前と、レビューのときに使う。業務用スキーマの規則と、PostgreSQL の設計の規則を扱う。BigQuery の集計、画面だけの変更、migration の適用の実行には使わない。
---

# DB の設計

## 優先順位

上の項目を優先する。

1. [data-model.md](../../rules/data-model.md) と [migrations/README.md](../../../infra/supabase/migrations/README.md)。適用は `db-migrate.yml` だけで、1 本ずつ行う。承認の範囲は [CLAUDE.md](../../../CLAUDE.md) §6。DB で直接 SQL を実行して変更しない。`supabase` CLI で migration を作らない。本番に適用していないファイルは、ALTER を追加せずに元のファイルを修正する。
2. この SKILL.md
3. [third-party/supabase-postgres/references/](third-party/supabase-postgres/references/)（下の表から、該当する 1〜3 本だけを開く）

## 必ず守る規則

- 主キーは `uuid` とする。通信の無い端末が先に ID を作成するため、連番に変えない（追記だけの記録の表は `bigint identity` でよい）。
- 既存の表はスキーマを付けずに書く（同じファイルを `dev` と `public` の両方へ適用するため）。業務の表は、`booking.` のようにスキーマを必ず付ける。
- 新しい表は、同じ migration の中で RLS を有効にし、権限をすべて取り消してから、必要な分だけを `app_api_rw` に付与する。
- 監査・取引の記録など**追記だけの表は、UPDATE・DELETE の権限を取り消す**。訂正は、打ち消しの行を追加して行う。
- 認可に `user_metadata` を使わない（利用者が自分で書き換えられるため）。
- ビューは作成者の権限で動作する。`security_invoker` を付けるか、公開しないスキーマに置く。
- `SECURITY DEFINER` の関数は `search_path` を固定し、実行できる役割を限定する。
- 外部の呼び出し（決済・連携・メール）をトランザクションの中で行わない。送信するものは `outbox` に登録する。
- 複数の行をロックする場合は、常に同じ順序で取得する。予約を変更する処理は、`booking.store_sync` の店舗の行を最初に取得する。
- 「無ければ追加する」処理は、upsert または一意制約で書く。検索してから追加する形にしない。
- 外部キーの列には索引を付ける。ただし、削除しない親と、常に別の列で検索する表には付けない。
- 1 件だけであることが条件のデータは、コードではなく、一意制約または除外制約で保証する。

## 資料と異なる規則

次の項目は、資料ではなくこのリポジトリの規則に従う。

| 資料の規則 | このリポジトリの規則 | 理由 |
| --- | --- | --- |
| 金額は `numeric` | `*_minor bigint`（最小通貨単位の整数）と `currency` | 決済会社と同じ単位で保存し、端数の処理を 1 か所にするため |
| 利用者ごとの RLS ポリシーを書く | RLS は有効、**ポリシーは作らない** | 業務の表は API だけが利用する。端末にはスキーマごと公開しない |
| `FORCE ROW LEVEL SECURITY` | 付けない | API のロールは BYPASSRLS で接続する。ポリシーが無い状態で強制すると、所有者の migration も失敗する |
| ロック専用の行を作らず advisory lock | 予約は `booking.store_sync` の行を `FOR UPDATE` | その行の番号（`last_seq`）を同じロックで更新するため。番号の不要な排他は advisory lock でよい |
| 制約は `DO $$ … pg_constraint …` で追加 | 新しい表では `CREATE TABLE` の中に書く | 追加の形が必要なのは、適用済みの表だけである |

## 開く資料

| 作業 | 資料 |
| --- | --- |
| 表・列の追加 | `schema-data-types` `schema-constraints` `schema-foreign-key-indexes` |
| 速度の改善 | `monitor-explain-analyze` → `query-missing-indexes` `query-composite-indexes` `query-partial-indexes` |
| 一覧を返す API | `data-pagination` `data-n-plus-one` |
| 同時の書き込み・競合 | `lock-short-transactions` `lock-deadlock-prevention` `data-upsert` |
| 順番に処理するジョブ | `lock-skip-locked` `lock-advisory` |
| 権限・公開範囲 | `security-privileges` `security-rls-basics` `security-rls-performance` |

## 確認

```bash
export PGHOST=/tmp PGPORT=55440 PGUSER=postgres
F=infra/supabase/migrations/<変更したファイル>
scripts/local-business/db.sh clone my_check    # 全 migration を先頭から適用した DB（使い方はこのファイルの先頭）
PGOPTIONS='-c search_path=dev,extensions' psql -X -q -v ON_ERROR_STOP=1 -d my_check -f "$F"    # 2 回目の適用の確認
node scripts/assert-migration-schema-scoped.mjs --target-schema dev "$F"
scripts/local-business/db.sh drop my_check
```

- **拒否されるべき書き込みが拒否されること**を、1 件以上実行して確認する（重複する予約、2 回目の請求、追記だけの表の UPDATE）。
- 速度を主張する場合は、`EXPLAIN (ANALYZE, BUFFERS)` の結果を PR に載せる。件数の少ない手元の DB の結果を根拠にしない。
