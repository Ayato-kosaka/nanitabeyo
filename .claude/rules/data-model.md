---
paths:
  - "infra/supabase/**"
  - "shared/converters/**"
  - "shared/prisma/**"
  - "api/prisma/**"
  - "api/src/**/*.repository.ts"
---

# データの構造と migration

設計の規則は `postgres-design` スキル、migration の作法は [infra/supabase/migrations/README.md](../../infra/supabase/migrations/README.md)、承認の範囲は `CLAUDE.md` §6 を正とする。

発生した問題: メニューの写真を専用の列に保存し、一般向けの店舗の提案に表示されない構成になった（[#2246](https://github.com/Ayato-kosaka/nanitabeyo/issues/2246)）。表示する画面を決める前に、表を設計したことが原因である。

## 設計の前に提出するもの

1. 保存する項目ごとの対応表を子チケットに載せる。空欄がある場合は、migration を作成しない。

   | 項目 | 登録する画面 | 保存先 | 表示する全画面 | 料理から店舗を探す画面での表示、有無・順序への影響（無い場合は理由） | 値が無い場合の表示 |
   | --- | --- | --- | --- | --- | --- |

2. 同じ役割の既存の表・列がある場合は、それを使う。使わない場合は理由を書く。登録済みのデータと矛盾する値（例: 休業日に既に入っている予約）の扱いも書く。料理の写真・動画は `dish_media` を使う（P11）。
3. 状態を複数の表に複製しない。読み取り時に判定できるものは、正とする 1 か所から判定する。

## チケットと PR

- **DB の変更だけの子チケットと、DB の変更だけの PR に分ける。** アプリのコードの変更を同じ PR に含めない。
- 子チケットには、変更する表・適用先・SQL・既存のデータへの影響・戻し方・必要な理由を書く。

- migration を追加・変更した PR では、同じ PR で [ER 図の原本](../../infra/supabase/erd/README.md)（`dictionary/`・`areas.json`）を修正し、`pnpm db:erd` で README を更新する。`pnpm db:erd:check` が PR の検査で確認する。
- オーナーへの DB の変更の説明には、`pnpm db:erd --base <変更前> --head <変更後>` が出力する差分の HTML を使う。

## migration の適用

- `db-migrate.yml` だけで適用する。dry run で対象と接続先を確認し、`from_file` と `to_file` に同じ名前を入れて 1 本ずつ適用する。
- **本番（`public`）への適用は、リリースの手順の中だけで行う。** 対象は、検証が完了し、リリースの手順書に記載されたものに限る。開発中の機能の migration は `dev` だけに適用する。
- 「migration の状況」などの質問には、質問された環境だけを答える。環境の指定が無い場合は `dev` とする。
- 適用する migration に、表・列の削除、行の一括削除が含まれる場合は、適用を止めて承認を得る。削除の前に、その環境で動作しているコードを、対象を参照しない版へ入れ替える。
- 本番に未適用の migration は、ALTER を追加せず、元のファイルを修正する。適用の範囲は、`db-migrate.yml` の最新の実行ログ（`Applying:` の行）で確認する。
- 新しい表は、同じファイルで RLS を有効にし、不要な権限を外す。

## 列を追加したとき

適用の起動と同時に、次の 4 点を更新する。更新していない場合、`db-migrate.yml` は main へ反映せずに失敗する。

1. `shared/converters/convert_<table>.ts`（双方向）
2. API の SELECT 文と `Pick` 型
3. `app-expo/data/*`、`scripts/db-checks/sql/*` などの fixture。書き写さず、再生成する（例: `UPDATE_RESTAURANT_SQL_SNAPSHOT=1`）
4. 試験。本番の処理を直接呼び出し、判定を複製しない

## 検査

`scripts/assert-drop-safe-for-deployed-code.mjs`、`scripts/assert-migration-schema-scoped.mjs`、`scripts/assert-db-ready-for-api.mjs`。登録から表示までの対応表は、`spec-gap-reviewer` が動作するコードと照合する。
