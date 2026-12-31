# migrations — DB 変更の進め方

**このディレクトリを触る前に、必ずここを読むこと。**

このリポジトリの本番と開発は「別 DB」ではなく **同じ DB の別スキーマ**である
（本番 = `public` / 開発 = `dev` / `test`）。壊れやすく、壊れたときの影響が大きい。

前提となる仕組み（`db-migrate.yml` / `scripts/apply-migration.sh`）:

- DB 側に適用済み台帳（schema_migrations 的なテーブル）は**無い**。適用記録は
  `db-migrate.yml` の dispatch ログだけである
- 適用は「`from_file` から `to_file` までを**ファイル名昇順で全部**流す」方式である。`to_file` を空にすると最後まで流れる。
  1 本だけ流すときは、両方に同じ名前を入れる。`public` への実適用では `to_file` を省略できない
- 名前を打ち間違えたら 1 本も流さずに止まる（`scripts/list-migrations.sh`）
- 接続先が思っているプロジェクトかは、流す前に [`scripts/assert-db-target.sh`](../../../scripts/assert-db-target.sh) が見る

したがってこの運用の成立条件はただひとつ、**「ファイル名順 = 適用順」が崩れないこと**である。
以下の規則はすべてこの不変条件を守るためにある。

---

## 規則 1. migration は「migration だけの小 PR」を先に main へ（migration-first）

**実適用（`dry_run: false`）は main ブランチからしか実行できない**（`db-migrate.yml` が拒否する）。
機能ブランチから dev へ先行適用することは禁止。

> 2026-08 に、機能ブランチ（#1469）から dev へ先行適用した結果、dev の schema と
> 噛み合うコードがそのブランチにしか無くなり、**main から api-development を
> デプロイできない**事故が起きた。DB を先行させたブランチが「唯一のデプロイ可能
> ブランチ」になるのは構造の必然なので、運用で先回りして防ぐ。

進め方:

1. 親 Issue の下に **DB 変更だけのサブ Issue** を立てる（規則 4 の様式）
2. **migration ファイルと [ER 図の原本](../erd/README.md) だけの小 PR** を作って main へマージする
   （表・列の説明が無い場合は、PR の検査が失敗する。アプリのコードは含めない）
   （schema.prisma / Prisma Client は次の適用ステップで自動 commit されるので含めなくてよい）
3. main から `db-migrate.yml` を dispatch して dev へ適用する
   （`regenerate_prisma: true` なら introspect 結果が main へ自動 commit される）
4. 機能ブランチは main を取り込み、新しいスキーマを使うコードを書く

ブランチから許可されるのは `dry_run: true` のみ（適用対象と静的検査の事前確認用）。

## 規則 2. ファイル名の日付は「書いた日」ではなく「適用列に並ぶ順序」

新しい migration のファイル名は、**main にある全ファイルより辞書順で後ろ**でなければ
ならない。PR の CI（`migration-order-check.yml`）が機械検査する。

- マージが遅れて main の最後尾より前の名前になってしまったら、**マージ前にリネーム**する。
  public 未適用のファイルはリネームし放題である（ファイル名は DB のどこにも記録されない）
- 並行する複数 PR が同じタイムスタンプを名乗っていても、この規則でマージ順に直列化される

## 規則 3. migration は後方互換（additive）に限る

migration は「それを使うコードがまだ無い main」へ先にマージされ、DB はコードより
先へ進む。したがって**古いコードのまま動き続けられる変更**だけを流してよい。

- OK: テーブル追加・NULLABLE 列追加・インデックス追加・制約の緩和
- NG（そのままでは流せない）: 列削除・リネーム・NOT NULL 化など、既存コードを壊す変更。
  **API が `findUnique`・`upsert` で使う一意制約の削除も含む。** 部分索引への置き換えも同じである。DB の側では条件の緩和だが、
  Prisma は部分索引を取り込まないため、`schema.prisma` の取り直しで型が無くなり、API をビルドできない。
  → **expand / contract** に分ける:
  ① 新しい形を追加（expand）→ ② コードを移行して**適用先の環境へデプロイし終える** →
  ③ 古い形を削除（contract）。①と③は別々の migration・別々の承認になる

### ⚠️ ② は「main へマージする」ではない。「**その環境で動いているコードを入れ替える**」である

2026-09-24 にこれを取り違えて事故った（[#2052](https://github.com/Ayato-kosaka/nanitabeyo/issues/2052)）。
`20260924T0100_drop_google_derived_columns.sql` を dev へ当てた **33 秒後**から
**dev の API が全件 500 になり、14 時間直らなかった**（約 15 万件）。

② のつもりで[追従の PR](https://github.com/Ayato-kosaka/nanitabeyo/pull/2051) を main へマージしてはいたが、
**dev の Cloud Run に載っていたのは 2026-09-10 の版**で、落とした 5 列をまだ読んでいた。
`shared` のビルド検算は通る（main は直っている）ので、**この取り違えは既存の門番では止まらない**。

**環境ごとに ② を数える。** dev へ contract を当てるなら dev の API を、
`public` へ当てるなら production の API を、それぞれ先に出し終えていること。

### 機械で止めている（2026-09-25 以降）

`db-migrate.yml` は**適用より前**に
[`scripts/assert-drop-safe-for-deployed-code.mjs`](../../../scripts/assert-drop-safe-for-deployed-code.mjs)
を走らせ、落とす列が **`api-deploy.yml` の «成功した最新 run» の `schema.prisma`** に
まだ宣言されていれば落とす（`dev` → `Deploy (development)` / `public` → `Deploy (production)`）。

- 落とす DDL が 1 つも無い migration（71 本のうち 67 本）では何もしない
- 載っている版が分からないときも**落ちる**（`--allow-unknown-deployment` で明示的に降りる）
- ⚠️ **見ているのは列の削除・改名とテーブル削除だけ**である。
  `NOT NULL` 化と型の縮小は同じ向きの事故になりうるが、まだ見ていない

これとは別に、API のコードが使う複数の列の一意制約の削除は、PR の検査
（[`scripts/test-db-guards.sh`](../../../scripts/test-db-guards.sh)）が止める。1 列だけの一意制約は見ていない。

## 規則 4. 適用は dry run の後に 1 本ずつ行う

承認の範囲は [CLAUDE.md](../../../CLAUDE.md) §6 だけを正とする（2026-12-24 にオーナーが適用の権限を委譲した）。

- 列・表の追加は、確認なしに適用してよい。**列・表の削除、行の一括削除は、1 本ごとにオーナーの承認を得る**
- `public`（`confirm_public: true`）には、検証が完了し、リリースの手順書に記載されたものだけを適用する
- 適用の後に、対象・日時・コミット・戻し方をサブ Issue に記録する

サブ Issue に書くこと:

```markdown
## 変更するテーブル

dish_media_external_embeddings

## 適用先

dev（public はまだ未適用のテーブルなので、public への適用は別途）

## SQL

（実際に流す DDL をそのまま貼る）

## 既存データへの影響

NULLABLE 列の追加のみ。既存行は書き換わらない（テーブル rewrite なし）

## ロールバック

ALTER TABLE ... DROP COLUMN ...;

## なぜ必要か

（どの機能が、この列が無いと成立しないのか）
```

`dry_run: true` で 1 回流し、対象ファイルと適用先スキーマをログで
確認してから実適用する。**`from_file` と `to_file` に同じ名前を入れ、対象の 1 本だけを流す。**
`to_file` を空にすると、対象外の後ろのファイルまで一緒に適用される。

## 規則 4-2. 業務スキーマの migration は、開発と本番が同居する DB へ流せない

`business` `booking` `payments` `ads` `voice` は DB に 1 つしか作れない。同居したまま `dev` へ流すと
外部キーが `dev.restaurants` を向いて固定され、本番の店を登録した瞬間に壊れる。
[`scripts/assert-shared-schema-safe.mjs`](../../../scripts/assert-shared-schema-safe.mjs) が流す前に止める。
先に[開発用の DB を分ける](../../../docs/runbooks/split-development-database.md)。

## 規則 5. 本番未適用の migration は、新しいファイルを積まずに直接直す

`public` にまだ当たっていない migration は、この世に「その形で存在した DB」が無い。
そこへ ALTER を積むと履歴が «作って → すぐ足す» という嘘の経緯になり、

- 後から読んだ人が「なぜ 2 段階なのか」を無駄に考える
- ALTER で足す列は必ず NULLABLE になり、本当は NOT NULL にしたかった列が経緯だけの
  理由で NULLABLE のまま固定される

という実害が出る。**元のファイルを直接書き換える小 PR を main へ積むこと。**

直接書き換えるときに必ずやること: `apply-migration.sh` は from_file 以降を毎回全部
流すので、`CREATE TABLE IF NOT EXISTS` は既にテーブルがある環境ではスキップされる。
つまり CREATE TABLE を直しただけでは、既に適用した環境（多くは dev）に反映されない。ファイル末尾の
「既存テーブルを現行仕様へ揃え直す」ブロックへも `ADD COLUMN IF NOT EXISTS` /
`DROP CONSTRAINT IF EXISTS` → `ADD CONSTRAINT` の形で同じ変更を書き、
**何度流しても同じ結果になる（冪等）**ようにすること。
`20260824T0200_create_dish_media_external_embeddings.sql` がその実例である。

## 規則 6. 本番適用済みの migration は**絶対に書き換えない**

`public` に当たったファイルを後から直すと、環境ごとに DB の形が違う状態を作る。
この場合だけ新しいファイルを積む。どちらなのかは下の手順で必ず確認すること。

### 例外: 流すたびに張り直す制約の定義は、後の migration とそろえる

本番に適用済みのファイルが `DROP CONSTRAINT` → `ADD CONSTRAINT` で制約を張り直していて、後の migration が
その制約の定義を変えるときは、**同じ PR で、適用済みのファイルの定義も新しい値にそろえる。**

理由: 適用済みの台帳が無いので、適用済みのファイルも再び流れることがある。古い定義のまま流すと、
新しい値の行がある DB では途中で停止し、無い DB では**停止せずに、後の変更だけが元に戻る**。
規則 6 の目的は環境ごとの形の違いを作らないことであり、この場合は、そろえないほうが違いを作る。

次の条件をすべて満たすときだけ行う。

1. 変えるのは、その制約の定義（`CREATE TABLE` の中と、張り直す処理の両方）と、値を説明する `COMMENT ON` だけである。
   表・列・索引・行を変える文には触れない
2. DB を変えるのは、新しい migration である。適用済みのファイルの書き換えだけで済ませない。2 つの定義は同じにする
3. 変更は制約の緩和である（規則 3）。新しい migration より先に流れても、既存の行と動いているコードが拒否されない
4. 新しい migration を適用し、**新しい値の行がある** DB に、そろえたファイルだけを流して、
   停止しないことと、列・制約・索引・行が変わらないことを確かめる

実例は `20260824T0200`・`20260826T0300`・`20260924T0200` と、`20261231T0000`・`T0300`・`T0400` の組である。

---

## 適用状況の調べ方と現在地

`db-migrate.yml` の実行履歴で、ジョブ名が `public スキーマへ migration を適用` /
`dev スキーマへ migration を適用` の run のログを見る。`📄 Applying:` の行が実際に
当たったファイルである。

```
gh api repos/{owner}/{repo}/actions/workflows/db-migrate.yml/runs
```

> **2026-12-31 時点の現在地**
>
> - `public`: `20260906T0000` まで（[2026-09-09 の run](https://github.com/Ayato-kosaka/nanitabeyo/actions/runs/34414144421)）と、
>   `20260924T0000`（[run](https://github.com/Ayato-kosaka/nanitabeyo/actions/runs/51627763358)）・
>   `20260924T0200`（[run](https://github.com/Ayato-kosaka/nanitabeyo/actions/runs/51627922884)）。
>   **残る 1 本は `20260924T0100`（列を消す。戻せない）。** ほかと一緒に流さず、承認を取ってから 1 本だけ流す。
>   順番は [release-restaurant-detail.md](../../../docs/runbooks/release-restaurant-detail.md)
> - `dev`: `20260924T0200` まで適用済み（[2026-09-25 の run](https://github.com/Ayato-kosaka/nanitabeyo/actions/runs/36087074412)）。
>   開発用の新しいプロジェクトも同じところまで適用済み（[手順](../../../docs/runbooks/split-development-database.md)）
> - `20261231T0000`〜`T0600` は、`public` と開発用の新しいプロジェクトの両方に適用済み（2026-12-31。
>   実行の一覧は [#2375](https://github.com/Ayato-kosaka/nanitabeyo/issues/2375)、`T0600` は [#2387](https://github.com/Ayato-kosaka/nanitabeyo/issues/2387)）
> - run のログは 90 日で消える。ログが無いときは、その run の commit にある最後のファイルを見る
> - `20261224T*`: `public` には適用していない（規則 5 のとおり直接直してよい）。開発用の新しいプロジェクトには、
>   2026-12-24 に `T0000`〜`T0600` を適用した（[最初の run](https://github.com/Ayato-kosaka/nanitabeyo/actions/runs/51655395775)・
>   [最後の run](https://github.com/Ayato-kosaka/nanitabeyo/actions/runs/51674771573)）。その後に表の形を改めたため、
>   `20261231T1200` で新しい形にそろえる（未適用。表・列を削除するため、承認が要る）
> - 店の機能を本番へ出すときの順番は
>   [release-store-features.md](../../../docs/runbooks/release-store-features.md)
>
> ⚠️ **`CREATE INDEX CONCURRENTLY` を含む migration を当てたら、`indisvalid` を必ず確認する。**
> 失敗しても INVALID な索引が残るだけで run は成功し、`IF NOT EXISTS` が以後黙って
> スキップし続ける。確認は読み取り専用の
> `scripts/db-checks/assert_index_valid.py` を `db-script-run.yml` から流す
> （`--schema public --index <名前>`）。v1.14 では 6 本が対象だった

## 補足: 適用後にやること

- `regenerate_prisma: true` で流すと `schema.prisma` と Prisma Client が
  **実行ブランチ（= main）へ自動 commit・push される**。api のデプロイ
  （`api-deploy.yml`）はこのコミット済み schema からビルドする（デプロイ時に
  DB を introspect しない）ので、これが型の正本である
- `shared/supabase/database.types.ts` は **`db-migrate.yml` が自動で再生成し、同じ commit で
  push する**（#1575）。手で直す必要は無い
- **手で追従させるのは `shared/converters/` だけ**である（`shared/converters/README.md`）。
  列が増減したら、対応する `convert_<table>.ts` の両方向の関数へ反映する
- `db-migrate.yml` は push する前に `pnpm -F shared build` を実行して
  「Supabase 型の列集合 ≡ Prisma 型の列集合」を検算する。**落ちた場合は main へ push せず**、
  生成物を `chore/db-introspect-<from_file>` ブランチへ退避して run を失敗させる。
  その場合はそのブランチから PR を作り、converters を追従させてマージすること。
  DB だけが先行する状態になるが、規則 3（additive のみ）の範囲なので既存コードは動き続ける
- `CREATE INDEX CONCURRENTLY` を含む migration は、適用後に**索引が VALID か必ず確認する**。
  失敗しても INVALID な索引が残り、`IF NOT EXISTS` が以後ずっとスキップする。
  確認は `scripts/db-checks/assert_index_valid.py` を `db-script-run.yml` から流す
