#!/usr/bin/env python3
"""読み取り専用マスタの 7 表を、スプレッドシートから書き出された JSON と同じ値に揃える（移行のときに 1 度だけ使う）。

    DATABASE_URL=... python3 scripts/static-master/import_static_master.py \\
        --schema dev --source-url https://<公開用の CDN>/<GCS_STATIC_MASTER_DIR_PATH>

- 既定は下見。DB へは読み取り専用で繋ぎ、差分だけを出す。書くのは --apply を付けたときだけ
- 本番（public）は、下見でも --allow-public が要る
- 7 表を 1 つのトランザクションで揃える。途中で失敗したら何も変わらない
- 表の画面などで直した履歴があれば止まる。古い JSON で上書きしないため（承知のうえなら --overwrite-edits）

⚠️ 出力は公開のログに残る。値を出すのは、もともと公開している config だけにしてある。
   user_roles は個人の ID なので件数だけ、ほかの表は行の ID と変わる列の名前だけを出す。
"""

from __future__ import annotations

import argparse
import json
import os
import pathlib
import sys
import urllib.request
from typing import Any, NamedTuple

import psycopg2
from psycopg2 import sql
from psycopg2.extras import Json

ACTOR = "import-static-master"


class Table(NamedTuple):
    name: str
    keys: tuple[str, ...]
    values: tuple[str, ...]

    @property
    def columns(self) -> tuple[str, ...]:
        return self.keys + self.values


# 参照される側が先。消すときは逆順に回す
TABLES = (
    Table("config", ("key",), ("value", "description")),
    Table("roles", ("id",), ("name", "description")),
    Table("permissions", ("id",), ("name", "description")),
    Table("role_permissions", ("role_id", "permission_id"), ()),
    Table("user_roles", ("user_id", "role_id"), ()),
    Table("prompt_families", ("id",), ("purpose", "name", "description", "weight")),
    Table(
        "prompt_variants",
        ("id",),
        ("family_id", "variant_number", "prompt_text", "improvement_note", "created_by", "metadata"),
    ),
)
# 空のセルは JSON では "" になる。DB では「無い」と「空の文字」を分ける
NULLABLE = {("config", "description"), ("prompt_variants", "improvement_note"), ("prompt_variants", "metadata")}

Row = dict[str, Any]
Rows = dict[tuple[str, ...], Row]


class ImportRefused(Exception):
    """人が見て直す必要がある。伏せるべき値を含めずに書く"""


class Changes(NamedTuple):
    added: Rows
    changed: dict[tuple[str, ...], list[str]]
    removed: Rows

    def __bool__(self) -> bool:
        return bool(self.added or self.changed or self.removed)


def read_source(url: str | None, directory: pathlib.Path | None, table: Table) -> tuple[Rows, str]:
    if directory:
        document = json.loads((directory / f"{table.name}.json").read_text("utf-8"))
    else:
        with urllib.request.urlopen(f"{str(url).rstrip('/')}/{table.name}.json", timeout=30) as response:
            document = json.load(response)
    rows = parse(table, document)
    # CDN は最長 1 時間前の JSON を返す。古い値の取り込みに気づけるよう、書き出した日時を下見に出す
    return rows, str((document.get("meta") or {}).get("updated_at", "不明"))


def parse(table: Table, document: Any) -> Rows:
    rows = document.get("data") if isinstance(document, dict) else None
    if not isinstance(rows, list) or not rows:
        raise ImportRefused(f"{table.name}.json に行がありません")
    parsed: Rows = {}
    for number, source in enumerate(rows, 1):
        # DB から書き出した config.json には description が無い。取り込むと説明が全部消える
        missing = [column for column in table.columns if column not in source]
        if missing:
            raise ImportRefused(f"{table.name}.json の {number} 行目に {', '.join(missing)} がありません")
        row = {column: source[column] for column in table.columns}
        for column in table.values:
            if row[column] == "" and (table.name, column) in NULLABLE:
                row[column] = None
        key = tuple(str(row[column]) for column in table.keys)
        if key in parsed:
            raise ImportRefused(f"{table.name}.json の {number} 行目のキーが、前の行と重なっています")
        parsed[key] = row
    return parsed


def compare(table: Table, current: Rows, wanted: Rows) -> Changes:
    changed = {
        key: columns
        for key, row in wanted.items()
        if key in current and (columns := [c for c in table.values if current[key][c] != row[c]])
    }
    return Changes(
        added={key: row for key, row in wanted.items() if key not in current},
        changed=changed,
        removed={key: row for key, row in current.items() if key not in wanted},
    )


def describe(table: Table, current: Rows, wanted: Rows, exported_at: str, changes: Changes) -> list[str]:
    summary = f"{table.name}: 追加 {len(changes.added)} / 変更 {len(changes.changed)} / 削除 {len(changes.removed)}"
    lines = [f"{summary}（DB {len(current)} 行 → JSON {len(wanted)} 行、書き出し {exported_at}）"]
    if table.name == "user_roles":
        return lines
    for mark, keys in (("+", changes.added), ("~", changes.changed), ("-", changes.removed)):
        for key in keys:
            line = f"  {mark} {' / '.join(key)}"
            if table.name == "config":
                before, after = (rows[key]["value"] if key in rows else "（なし）" for rows in (current, wanted))
                line += f": {before} → {after}" if before != after else f": {', '.join(changes.changed[key])}"
            elif mark == "~":
                line += f": {', '.join(changes.changed[key])}"
            lines.append(line)
    return lines


def fetch(cursor: Any, table: Table) -> Rows:
    cursor.execute("SELECT row_security_active(%s::regclass)", (table.name,))
    if cursor.fetchone()[0]:
        raise ImportRefused("この接続のロールからは行が見えません（RLS）。全部が「追加」に見えるので、比べられません")
    cursor.execute(
        sql.SQL("SELECT {} FROM {}").format(
            sql.SQL(", ").join(
                # uuid と enum は文字列で比べる
                sql.SQL("{}::text").format(sql.Identifier(column))
                if column in table.keys or column in ("family_id", "purpose")
                else sql.Identifier(column)
                for column in table.columns
            ),
            sql.Identifier(table.name),
        )
    )
    rows = [dict(zip(table.columns, record)) for record in cursor.fetchall()]
    return {tuple(row[column] for column in table.keys): row for row in rows}


def assert_no_edits(cursor: Any) -> None:
    cursor.execute(
        "SELECT table_name, count(*) FROM static_master_changes WHERE changed_by <> %s GROUP BY 1 ORDER BY 1",
        (ACTOR,),
    )
    edits = cursor.fetchall()
    if edits:
        found = ", ".join(f"{name} {count} 件" for name, count in edits)
        raise ImportRefused(f"DB で直接直した履歴があります（{found}）。JSON で上書きしてよいときだけ --overwrite-edits を付けてください")


def write(cursor: Any, table: Table, wanted: Rows, changes: Changes) -> None:
    where = sql.SQL(" AND ").join(
        sql.SQL("{}::text = {}").format(sql.Identifier(key), sql.Placeholder(key)) for key in table.keys
    )

    def parameters(row: Row) -> Row:
        return {column: Json(value) if isinstance(value, (dict, list)) else value for column, value in row.items()}

    for key, columns in changes.changed.items():
        cursor.execute(
            sql.SQL("UPDATE {} SET {} WHERE {}").format(
                sql.Identifier(table.name),
                sql.SQL(", ").join(
                    sql.SQL("{} = {}").format(sql.Identifier(column), sql.Placeholder(column)) for column in columns
                ),
                where,
            ),
            parameters(wanted[key]),
        )
    for row in changes.added.values():
        cursor.execute(
            sql.SQL("INSERT INTO {} ({}) VALUES ({})").format(
                sql.Identifier(table.name),
                sql.SQL(", ").join(map(sql.Identifier, table.columns)),
                sql.SQL(", ").join(map(sql.Placeholder, table.columns)),
            ),
            parameters(row),
        )


def remove(cursor: Any, table: Table, changes: Changes) -> None:
    for key in changes.removed:
        cursor.execute(
            sql.SQL("DELETE FROM {} WHERE {}").format(
                sql.Identifier(table.name),
                sql.SQL(" AND ").join(sql.SQL("{}::text = %s").format(sql.Identifier(column)) for column in table.keys),
            ),
            key,
        )


def validate_checks(cursor: Any) -> int:
    """migration が NOT VALID で付けた検査を、揃えたあとの全部の行に効かせる"""
    cursor.execute(
        "SELECT conrelid::regclass::text, conname FROM pg_constraint"
        " WHERE NOT convalidated AND contype = 'c' AND conrelid = ANY (%s::regclass[])",
        ([table.name for table in TABLES],),
    )
    pending = cursor.fetchall()
    for table_name, constraint in pending:
        cursor.execute(
            sql.SQL("ALTER TABLE {} VALIDATE CONSTRAINT {}").format(
                sql.Identifier(*table_name.split(".")), sql.Identifier(constraint)
            )
        )
    return len(pending)


def run(args: argparse.Namespace) -> None:
    if args.schema == "public" and not args.allow_public:
        raise ImportRefused("public（本番）には --allow-public が必要です")
    url = os.environ.get("DATABASE_URL")
    if not url:
        raise ImportRefused("DATABASE_URL が必要です")
    sources = {table.name: read_source(args.source_url, args.source_dir, table) for table in TABLES}

    connection = psycopg2.connect(url, connect_timeout=15)
    try:
        connection.set_session(readonly=not args.apply)
        with connection.cursor() as cursor:
            cursor.execute(sql.SQL("SET LOCAL search_path TO {}").format(sql.Identifier(args.schema)))
            cursor.execute("SET LOCAL lock_timeout = '5s'")
            cursor.execute("SELECT to_regclass('static_master_changes') IS NOT NULL")
            if not cursor.fetchone()[0]:
                raise ImportRefused(f"{args.schema} に履歴の表がありません。先に 20261224T0600 の migration を流してください")
            if args.apply:
                # 比べてから書くまでの間に、人が直した値を消さない（読むのは止めない）
                cursor.execute(
                    sql.SQL("LOCK TABLE {} IN SHARE ROW EXCLUSIVE MODE").format(
                        sql.SQL(", ").join(sql.Identifier(table.name) for table in TABLES)
                    )
                )
            if not args.overwrite_edits:
                assert_no_edits(cursor)

            plans = []
            for table in TABLES:
                current, (wanted, exported_at) = fetch(cursor, table), sources[table.name]
                changes = compare(table, current, wanted)
                plans.append((table, wanted, changes))
                print("\n".join(describe(table, current, wanted, exported_at, changes)))

            if not args.apply:
                print("下見です。DB は変えていません（書くには --apply）")
                return
            cursor.execute("SELECT set_config('app.actor', %s, true)", (ACTOR,))
            for table, _, changes in reversed(plans):
                remove(cursor, table, changes)
            for table, wanted, changes in plans:
                write(cursor, table, wanted, changes)
            for table, wanted, _ in plans:
                if compare(table, fetch(cursor, table), wanted):
                    raise ImportRefused(f"{table.name} を書いたあとも JSON と一致しません。何も変えずに戻します")
            checked = validate_checks(cursor)
        connection.commit()
        print(f"{args.schema} を JSON に揃えました（値の検査 {checked} 個を、既にある行にも効かせました）")
    finally:
        connection.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="読み取り専用マスタの 7 表を JSON と同じ値に揃えます")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--source-url", help="7 つの JSON が置いてある場所の URL")
    source.add_argument("--source-dir", type=pathlib.Path, help="7 つの JSON を置いたフォルダ")
    parser.add_argument("--schema", choices=("dev", "public"), required=True)
    parser.add_argument("--apply", action="store_true", help="付けたときだけ書く。既定は下見")
    parser.add_argument("--allow-public", action="store_true", help="本番に繋ぐとき")
    parser.add_argument("--overwrite-edits", action="store_true", help="DB で直接直した値を JSON で上書きする")
    try:
        run(parser.parse_args())
    except ImportRefused as reason:
        print(f"中止: {reason}", file=sys.stderr)
        return 1
    except psycopg2.Error as error:
        # DETAIL には行の中身（個人の ID を含む）が入るので、そのまま出さない
        diagnosis = error.diag
        print(
            f"中止: DB のエラー {error.pgcode or type(error).__name__}"
            f" 表={diagnosis.table_name} 制約={diagnosis.constraint_name}。何も変えていません",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
