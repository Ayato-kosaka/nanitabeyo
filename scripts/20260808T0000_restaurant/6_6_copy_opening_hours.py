#!/usr/bin/env python3
"""#2194 店の営業時間を、ある環境から別の環境へ写す（開発 → 本番）。

`6_1`（OSM）と `6_3`（公式サイト）は本番へ書かない。開発で確かめた行だけを、
BigQuery も公式サイトも Google も呼ばずに写すための入口がこれである。

    開発の DB ──export──▶ CSV ──import──▶ 写す先の DB
                 (読むだけ)        (既定は読むだけ。--apply で書く)

書き出しと取り込みを分けてあるのは、開発用の DB を別プロジェクトへ分けた後は
1 本の接続から両方が見えなくなるため。CSV を挟めば手順が変わらない。

    # 1. 書き出す（読むだけ）
    6_6_copy_opening_hours.py export --schema dev --file /tmp/hours.csv
    # 2. 何店に当たるかを見る（読むだけ）
    6_6_copy_opening_hours.py import --schema public --allow-public --file /tmp/hours.csv
    # 3. 書く
    6_6_copy_opening_hours.py import --schema public --allow-public --file /tmp/hours.csv --apply

`--file` は `gs://` でもよい（db-script-run.yml は job ごとにファイルが消えるので、
そこから流すときは gs:// にする。置き場所と権限は README の「同期前 backup の読み戻し権限」）。

写し方の決まり:

- 店は `google_place_id` で突き合わせる。`restaurants.id` は環境ごとに違うので、CSV にも書かない
- 触るのは `osm` と `official_site` の行だけ。`user` と `owner` の行は読みも書きもしない
- 店 × 出どころの組ごとに «消して入れる»。何度流しても同じ結果になる
- 写す先の方が新しく取った組は飛ばす（古い CSV を流し直して巻き戻さない）
- CSV に無い組は消さない。開発で «読めなくなった» だけの店を、写す先から消す根拠にならない

⚠️ 入れると、時間帯つきの検索が «時間外と分かっている店» を候補から外し始める。
   候補が減るので、先に 0 件率を控えておくこと。

環境変数: DATABASE_URL … PostgreSQL の接続文字列（必須。出力はしない）
"""

from __future__ import annotations

import argparse
import csv
import sys
import tempfile
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

COPY_SOURCES = ("osm", "official_site")
CSV_COLUMNS = (
    "google_place_id",
    "source",
    "day_of_week",
    "opens_at",
    "closes_at",
    "fetched_at",
    "source_url",
)

# crosses_midnight は書き出さない。opens_at / closes_at から一意に決まる値で、
# CSV に載せると «時刻と食い違う行» を作れてしまう。
EXPORT_SQL = """
COPY (
  SELECT r.google_place_id, h.source, h.day_of_week, h.opens_at, h.closes_at,
         h.fetched_at, h.source_url
  FROM restaurant_opening_hours h
  JOIN restaurants r ON r.id = h.restaurant_id
  WHERE h.source IN ('osm', 'official_site')
  ORDER BY r.google_place_id, h.source, h.day_of_week, h.opens_at
) TO STDOUT WITH (FORMAT CSV, HEADER TRUE)
"""

# 値の検査は型と制約に任せる。1 行でもおかしければ COPY ごと失敗し、何も書かれない。
CREATE_STAGING_SQL = """
CREATE TEMP TABLE hours_copy_staging (
  google_place_id TEXT NOT NULL CHECK (google_place_id <> ''),
  source          TEXT NOT NULL CHECK (source IN ('osm', 'official_site')),
  day_of_week     SMALLINT NOT NULL CHECK (day_of_week BETWEEN 0 AND 6),
  opens_at        TIME NOT NULL,
  closes_at       TIME NOT NULL,
  fetched_at      TIMESTAMPTZ NOT NULL,
  source_url      TEXT,
  PRIMARY KEY (google_place_id, source, day_of_week, opens_at)
) ON COMMIT DROP
"""

COPY_STAGING_SQL = "COPY hours_copy_staging FROM STDIN WITH (FORMAT CSV, HEADER TRUE)"

_DIGEST = (
    "md5(string_agg(concat_ws('|', {t}.day_of_week, {t}.opens_at, {t}.closes_at, "
    "{t}.fetched_at, {t}.source_url), ',' ORDER BY {t}.day_of_week, {t}.opens_at))"
)

# 組ごとに «どうするか» を 1 つに決める。表示も書き込みも検算も、全部この 1 つの判定を使う
PLAN_SQL = f"""
WITH incoming AS (
  SELECT s.google_place_id, s.source, COUNT(*) AS row_count,
         MAX(s.fetched_at) AS fetched_at, {_DIGEST.format(t="s")} AS digest
  FROM hours_copy_staging s
  GROUP BY s.google_place_id, s.source
),
existing AS (
  SELECT h.restaurant_id, h.source, COUNT(*) AS row_count,
         MAX(h.fetched_at) AS fetched_at, {_DIGEST.format(t="h")} AS digest
  FROM restaurant_opening_hours h
  WHERE h.source IN ('osm', 'official_site')
  GROUP BY h.restaurant_id, h.source
)
SELECT i.google_place_id, i.source, r.id AS restaurant_id,
       i.row_count, COALESCE(e.row_count, 0) AS existing_row_count,
       CASE
         WHEN r.id IS NULL                                     THEN 'unmatched'
         WHEN e.restaurant_id IS NULL                          THEN 'add'
         WHEN e.digest = i.digest                              THEN 'same'
         WHEN e.fetched_at > i.fetched_at AND NOT %(overwrite)s THEN 'newer_in_target'
         ELSE 'replace'
       END AS action
FROM incoming i
LEFT JOIN restaurants r ON r.google_place_id = i.google_place_id
LEFT JOIN existing e ON e.restaurant_id = r.id AND e.source = i.source
"""

CREATE_PLAN_SQL = f"CREATE TEMP TABLE hours_copy_plan ON COMMIT DROP AS {PLAN_SQL}"

SUMMARY_SQL = """
SELECT source, action, COUNT(*), SUM(row_count), SUM(existing_row_count)
FROM hours_copy_plan
GROUP BY source, action
ORDER BY source, action
"""

# 写す先にはあるが CSV に無い組。消さないが、数は見せる
NOT_IN_FILE_SQL = """
SELECT h.source, COUNT(DISTINCT h.restaurant_id)
FROM restaurant_opening_hours h
JOIN restaurants r ON r.id = h.restaurant_id
WHERE h.source IN ('osm', 'official_site')
  AND NOT EXISTS (
    SELECT 1 FROM hours_copy_staging s
    WHERE s.google_place_id = r.google_place_id AND s.source = h.source
  )
GROUP BY h.source
ORDER BY h.source
"""

DELETE_SQL = """
DELETE FROM restaurant_opening_hours h
USING hours_copy_plan p
WHERE p.action IN ('add', 'replace')
  AND h.restaurant_id = p.restaurant_id
  AND h.source = p.source
  AND h.source IN ('osm', 'official_site')
"""

INSERT_SQL = """
INSERT INTO restaurant_opening_hours
  (restaurant_id, source, day_of_week, opens_at, closes_at, crosses_midnight, fetched_at, source_url)
SELECT p.restaurant_id, s.source, s.day_of_week, s.opens_at, s.closes_at,
       s.closes_at <= s.opens_at, s.fetched_at, s.source_url
FROM hours_copy_plan p
JOIN hours_copy_staging s USING (google_place_id, source)
WHERE p.action IN ('add', 'replace')
"""

COUNT_UNTOUCHED_SQL = """
SELECT COUNT(*) FROM restaurant_opening_hours WHERE source NOT IN ('osm', 'official_site')
"""

ACTION_LABELS = {
    "add": "新しく入る",
    "replace": "入れ替わる",
    "same": "すでに同じ（何もしない）",
    "newer_in_target": "写す先の方が新しい（飛ばす）",
    "unmatched": "写す先に店が無い（飛ばす）",
}


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="店の営業時間を別の環境へ写す")
    commands = parser.add_subparsers(dest="command", required=True)

    export = commands.add_parser("export", help="CSV へ書き出す（読むだけ）")
    export.add_argument("--schema", choices=["dev", "public"], default="dev")
    export.add_argument("--file", required=True, help="書き出し先。gs:// も可")

    load = commands.add_parser("import", help="CSV から取り込む（既定は読むだけ）")
    load.add_argument("--schema", choices=["dev", "public"], required=True)
    load.add_argument("--file", required=True, help="export で作った CSV。gs:// も可")
    load.add_argument("--allow-public", action="store_true", help="--schema public のとき必須")
    load.add_argument("--apply", action="store_true", help="書き込む（既定は書かない）")
    load.add_argument(
        "--overwrite-newer",
        action="store_true",
        help="写す先の方が新しい組も置き換える（控えの CSV で元へ戻すときだけ使う）",
    )
    args = parser.parse_args(argv)
    # 接続する前に止める。connect_postgres も同じ検査を持つが、そちらは接続文字列が要る
    if args.command == "import" and args.schema == "public" and not args.allow_public:
        parser.error("--schema public には --allow-public が必要です")
    return args


def check_csv(path: Path) -> int:
    """見出しと出どころを見て、行数を返す。接続する前に分かる間違いをここで止める。

    ``user`` / ``owner`` の行が混ざった CSV は、COPY の制約でも止まる。ここで先に見るのは
    «何行目の何が悪いか» を、データベースのエラー文ではなく言葉で返すため。
    """

    with path.open(encoding="utf-8", newline="") as stream:
        reader = csv.reader(stream)
        header = next(reader, None)
        if header is None or tuple(header) != CSV_COLUMNS:
            raise ValueError(
                f"CSV の見出しが違います。export で作ったファイルを渡してください: {header}"
            )
        source_at = CSV_COLUMNS.index("source")
        count = 0
        for row in reader:
            if len(row) != len(CSV_COLUMNS):
                raise ValueError(f"{reader.line_num} 行目の列の数が違います: {len(row)} 列")
            if row[source_at] not in COPY_SOURCES:
                raise ValueError(
                    f"{reader.line_num} 行目の出どころは写せません: {row[source_at]!r}"
                    f"（写せるのは {' / '.join(COPY_SOURCES)}）"
                )
            count += 1
    if count == 0:
        raise ValueError("CSV に行がありません")
    return count


def _gcs_blob(uri: str) -> Any:
    from google.cloud import storage

    bucket, _, name = uri.removeprefix("gs://").partition("/")
    if not bucket or not name:
        raise ValueError(f"gs://<バケット>/<パス> の形にしてください: {uri}")
    return storage.Client().bucket(bucket).blob(name)


@contextmanager
def local_file(location: str, *, upload: bool) -> Iterator[Path]:
    """``--file`` を手元のファイルとして扱わせる。gs:// なら一時ファイルを挟む。"""

    if not location.startswith("gs://"):
        yield Path(location)
        return
    blob = _gcs_blob(location)
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "opening_hours.csv"
        if not upload:
            blob.download_to_filename(str(path))
        yield path
        if upload:
            blob.upload_from_filename(str(path), content_type="text/csv")


def export_hours(connection: Any, path: Path) -> int:
    with connection.cursor() as cursor:
        cursor.execute("SET TRANSACTION READ ONLY")
        cursor.execute("SET LOCAL TimeZone = 'UTC'")
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("w", encoding="utf-8", newline="") as stream:
            cursor.copy_expert(EXPORT_SQL, stream)
    connection.rollback()
    return check_csv(path)


def _print_plan(cursor: Any) -> None:
    cursor.execute(SUMMARY_SQL)
    print("| 出どころ | どうなるか | 店 | 入る行 | いまある行 |")
    print("|---|---|---:|---:|---:|")
    for source, action, stores, rows, existing in cursor.fetchall():
        print(f"| {source} | {ACTION_LABELS[action]} | {stores:,} | {rows:,} | {existing:,} |")
    cursor.execute(NOT_IN_FILE_SQL)
    for source, stores in cursor.fetchall():
        print(f"CSV に無いので触らない店（{source}）: {stores:,} 店")


def import_hours(connection: Any, path: Path, *, apply: bool, overwrite_newer: bool) -> dict[str, int]:
    """写す。``apply`` でなければ、当たる数を出すだけで必ず巻き戻す。"""

    params = {"overwrite": overwrite_newer}
    with connection.cursor() as cursor:
        cursor.execute(CREATE_STAGING_SQL)
        with path.open(encoding="utf-8", newline="") as stream:
            cursor.copy_expert(COPY_STAGING_SQL, stream)
        cursor.execute("ANALYZE hours_copy_staging")
        cursor.execute(CREATE_PLAN_SQL, params)
        if not apply:
            # 一時表を作り終えてから読み取り専用にする。以降は書く文を足し間違えても通らない
            cursor.execute("SET TRANSACTION READ ONLY")
        _print_plan(cursor)
        if not apply:
            connection.rollback()
            return {"deleted": 0, "inserted": 0}

        cursor.execute(COUNT_UNTOUCHED_SQL)
        untouched_before = cursor.fetchone()[0]
        cursor.execute(DELETE_SQL)
        deleted = cursor.rowcount
        cursor.execute(INSERT_SQL)
        inserted = cursor.rowcount

        # 書いた結果を同じ判定にもう一度かける。全部 «すでに同じ» にならなければ確定しない
        cursor.execute(
            f"SELECT COUNT(*) FROM ({PLAN_SQL}) p WHERE p.action IN ('add', 'replace')", params
        )
        unfinished = cursor.fetchone()[0]
        cursor.execute(COUNT_UNTOUCHED_SQL)
        untouched_after = cursor.fetchone()[0]
        if unfinished or untouched_before != untouched_after:
            connection.rollback()
            raise RuntimeError(
                f"検算が合わないので巻き戻しました（写しきれていない組 {unfinished} / "
                f"利用者と店の行 {untouched_before} → {untouched_after}）"
            )
    connection.commit()
    return {"deleted": deleted, "inserted": inserted}


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

    # psycopg2 と google-cloud が要るので、引数の間違いを返したあとに読む
    from pg_sync_common import connect_postgres
    from pipeline_common import configure_logging

    configure_logging()
    if args.command == "export":
        with local_file(args.file, upload=True) as path:
            # 書き出しは読むだけなので、public でも合言葉を求めない
            connection = connect_postgres(args.schema, allow_public=True)
            try:
                count = export_hours(connection, path)
            finally:
                connection.close()
        print(f"{args.schema} から {count:,} 行を書き出しました: {args.file}")
        return 0

    with local_file(args.file, upload=False) as path:
        print(f"CSV: {check_csv(path):,} 行 / 写す先: {args.schema}")
        connection = connect_postgres(args.schema, allow_public=args.allow_public)
        try:
            result = import_hours(
                connection, path, apply=args.apply, overwrite_newer=args.overwrite_newer
            )
        finally:
            connection.close()
    if not args.apply:
        print("書いていません。書くには --apply を付けます。先に export で写す先の控えを取ってください。")
        return 0
    print(f"書きました: 消した行 {result['deleted']:,} / 入れた行 {result['inserted']:,}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
