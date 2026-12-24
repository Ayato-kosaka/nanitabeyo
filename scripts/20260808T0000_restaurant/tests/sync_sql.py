#!/usr/bin/env python3
"""9_1 が流す SQL を、写経せずに取り出す。

`apply_sync` を実際に呼び、ラベルごとの文を受け取る。ソースを正規表現で切り出さないので、
条件の組み立て方を変えてもここは直さなくてよい。BigQuery にも PostgreSQL にもつながない。

    python3 sync_sql.py "値 UPDATE"
"""

from __future__ import annotations

import argparse
import importlib.util
import re
import sys
import types
from pathlib import Path
from unittest import mock

PIPELINE_DIR = Path(__file__).resolve().parent.parent
SYNC_SCRIPT = PIPELINE_DIR / "9_1_sync_restaurants.py"


def load_script(path: Path) -> types.ModuleType:
    """番号付きのスクリプトを読み込む。Google の部品は代役にし、psycopg2 は無いときだけ代役にする。"""
    names = ["google", "google.cloud", "google.cloud.bigquery", "google.api_core", "google.api_core.exceptions"]
    if importlib.util.find_spec("psycopg2") is None:
        names += ["psycopg2", "psycopg2.extensions"]
    spec = importlib.util.spec_from_file_location(f"loaded_{path.stem}", path)
    module = importlib.util.module_from_spec(spec)
    fakes = {name: mock.MagicMock(name=name) for name in names}
    with (
        mock.patch.dict(sys.modules, {**fakes, spec.name: module}),
        mock.patch.object(sys, "path", [str(PIPELINE_DIR), *sys.path]),
    ):
        spec.loader.exec_module(module)
    return module


def sync_statements(path: Path = SYNC_SCRIPT, columns: frozenset[str] = frozenset()) -> dict[str, str]:
    """`apply_sync` が流す文を «ラベル -> SQL» で返す（流す順）。

    `columns` は、DB によって在ったり無かったりする列のうち «在る» ことにするもの。
    """
    statements: dict[str, str] = {}
    module = load_script(path)
    module.staging_key_ranges = lambda _cursor: []
    module.table_columns = lambda _cursor, _table: columns
    module.execute_in_key_ranges = lambda _cursor, label, sql, _ranges: statements.update({label: sql})
    module.apply_sync(mock.MagicMock())
    return statements


def for_psql(sql: str) -> str:
    """psycopg2 の書き方を psql が読める形へ直す。

    ⚠️ バッチの範囲条件は落とす（psql は名前付きの引数を解釈できない）。«条件が付いていること» は
       test_9_1_batched_statements.py が縛る。
    """
    sql = re.sub(r"\n\s*AND s\.google_place_id (>|<=) %\(\w+\)s", "", sql)
    return sql.strip().replace("%%", "%")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("label")
    args = parser.parse_args()
    statements = sync_statements()
    if args.label not in statements:
        sys.exit(f"«{args.label}» がありません。あるのは: {', '.join(statements)}")
    sys.stdout.write(for_psql(statements[args.label]))


if __name__ == "__main__":
    main()
