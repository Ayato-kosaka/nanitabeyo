"""本物の Postgres に対して、読み取り専用マスタの取り込みと、表の側の制約・履歴・権限を確かめる。

    DATABASE_URL=... python3 scripts/static-master/check_against_database.py

⚠️ 7 表の中身を消して作り直す。**自分用に作った DB にだけ当てること**（localhost 以外は断る）。
"""

from __future__ import annotations

import json
import os
import pathlib
import subprocess
import sys
import tempfile
import unittest
import urllib.parse
import uuid

import psycopg2

SCRIPT = pathlib.Path(__file__).resolve().parent / "import_static_master.py"
MIGRATION = SCRIPT.parents[2] / "infra/supabase/migrations/20261224T0600_make_static_masters_editable.sql"
DATABASE_URL = os.environ["DATABASE_URL"]
SCHEMA = os.getenv("DB_SCHEMA", "dev")
if (urllib.parse.urlparse(DATABASE_URL).hostname or "localhost") not in ("localhost", "127.0.0.1", "postgres"):
    sys.exit("自分用の DB にだけ当ててください")

USER, ROLE, PERMISSION, FAMILY, VARIANT = (str(uuid.uuid4()) for _ in range(5))
SECRET_PROMPT = "確認用のプロンプト全文"
EXPORTED_AT = "2026-01-02T03:04:05.000Z"
MASTERS: dict[str, list[dict]] = {
    "config": [
        {"key": "is_maintenance", "value": "false", "description": "全部を止める"},
        {"key": "v1_search_result_restaurants_number", "value": "5", "description": ""},
    ],
    "roles": [{"id": ROLE, "name": "admin", "description": "管理者"}],
    "permissions": [{"id": PERMISSION, "name": "tools.update-images", "description": "画像の更新"}],
    "role_permissions": [{"role_id": ROLE, "permission_id": PERMISSION}],
    "user_roles": [{"user_id": USER, "role_id": ROLE}],
    "prompt_families": [
        {"id": FAMILY, "purpose": "dish_category_recommendations", "name": "本番", "description": "説明", "weight": 1}
    ],
    "prompt_variants": [
        {
            "id": VARIANT,
            "family_id": FAMILY,
            "variant_number": 1,
            "prompt_text": SECRET_PROMPT,
            "improvement_note": "",
            "created_by": "作成者",
            "metadata": "",
        }
    ],
}


class ImportTest(unittest.TestCase):
    def setUp(self) -> None:
        self.masters = json.loads(json.dumps(MASTERS))
        self.conn = psycopg2.connect(DATABASE_URL)
        self.conn.autocommit = True
        self.cur = self.conn.cursor()
        self.cur.execute(f"SET search_path TO {SCHEMA}")
        # 履歴は追記だけなので、トリガーを止めて空にする
        self.cur.execute("SET session_replication_role = replica")
        for table in ("static_master_changes", *reversed(MASTERS)):
            self.cur.execute(f"DELETE FROM {table}")
        self.cur.execute("SET session_replication_role = DEFAULT")

    def tearDown(self) -> None:
        self.conn.close()

    def run_script(self, *args: str, schema: str = SCHEMA) -> subprocess.CompletedProcess[str]:
        with tempfile.TemporaryDirectory() as directory:
            for table, rows in self.masters.items():
                document = {"meta": {"updated_at": EXPORTED_AT}, "data": rows}
                (pathlib.Path(directory) / f"{table}.json").write_text(json.dumps(document), "utf-8")
            allow = ["--allow-public"] if schema == "public" and SCHEMA == "public" else []
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "--source-dir", directory, "--schema", schema, *allow, *args],
                capture_output=True,
                text=True,
            )
        # どの経路でも、個人の ID とプロンプトの全文がログに出ないこと
        for hidden in (USER, SECRET_PROMPT):
            self.assertNotIn(hidden, result.stdout + result.stderr)
        return result

    def value(self, statement: str, *parameters: object) -> object:
        self.cur.execute(statement, parameters or None)
        row = self.cur.fetchone()
        return row and row[0]

    def refuse(self, statement: str) -> str:
        with self.assertRaises(psycopg2.Error) as caught:
            self.cur.execute(statement)
        return caught.exception.diag.constraint_name or caught.exception.pgcode

    def test_preview_changes_nothing(self) -> None:
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("config: 追加 2 / 変更 0 / 削除 0", result.stdout)
        self.assertEqual(result.stdout.count(EXPORTED_AT), len(MASTERS))
        self.assertIn("+ is_maintenance: （なし） → false", result.stdout)
        self.assertEqual(self.value("SELECT count(*) FROM config"), 0)

    def test_apply_makes_the_tables_equal_and_records_who(self) -> None:
        self.cur.execute("SET app.actor = 'import-static-master'")
        self.cur.execute("INSERT INTO config VALUES ('is_maintenance', 'true', 'x'), ('leftover_key', '1', NULL)")
        result = self.run_script("--apply")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("config: 追加 1 / 変更 1 / 削除 1", result.stdout)
        self.assertIn("user_roles: 追加 1", result.stdout)
        self.cur.execute("SELECT key, value, description, updated_by FROM config ORDER BY key")
        self.assertEqual(
            self.cur.fetchall(),
            [
                ("is_maintenance", "false", "全部を止める", "import-static-master"),
                ("v1_search_result_restaurants_number", "5", None, "import-static-master"),
            ],
        )
        self.assertEqual(self.value("SELECT metadata IS NULL AND improvement_note IS NULL FROM prompt_variants"), True)
        self.assertEqual(
            self.value(
                "SELECT count(*) FROM pg_constraint WHERE NOT convalidated AND conrelid = ANY (%s::regclass[])",
                list(MASTERS),
            ),
            0,
        )

        recorded = self.value("SELECT count(*) FROM static_master_changes")
        again = self.run_script("--apply")
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertNotIn("追加 1", again.stdout)
        self.assertEqual(self.value("SELECT count(*) FROM static_master_changes"), recorded)

    def test_does_not_overwrite_what_a_person_changed(self) -> None:
        self.run_script("--apply")
        self.cur.execute("UPDATE config SET value = 'true' WHERE key = 'is_maintenance'")
        for args in ((), ("--apply",)):
            result = self.run_script(*args)
            self.assertEqual(result.returncode, 1)
            self.assertIn("config 1 件", result.stderr)
        self.assertEqual(self.value("SELECT value FROM config WHERE key = 'is_maintenance'"), "true")
        self.assertEqual(self.run_script("--apply", "--overwrite-edits").returncode, 0)
        self.assertEqual(self.value("SELECT value FROM config WHERE key = 'is_maintenance'"), "false")

    def test_a_bad_row_leaves_everything_as_it_was(self) -> None:
        self.masters["user_roles"][0]["role_id"] = str(uuid.uuid4())
        result = self.run_script("--apply")
        self.assertEqual(result.returncode, 1)
        self.assertIn("user_roles_role_id_fkey", result.stderr)
        self.assertEqual(self.value("SELECT count(*) FROM config"), 0)

    def test_refuses_a_json_written_by_the_api(self) -> None:
        del self.masters["config"][1]["description"]
        result = self.run_script("--apply")
        self.assertEqual(result.returncode, 1)
        self.assertIn("description がありません", result.stderr)

    @unittest.skipIf(SCHEMA == "public", "public に当てているときは許可を付けて流す")
    def test_public_needs_permission(self) -> None:
        result = self.run_script(schema="public")
        self.assertEqual(result.returncode, 1)
        self.assertIn("--allow-public", result.stderr)

    def test_the_tables_reject_values_the_api_cannot_use(self) -> None:
        self.run_script("--apply")
        for key, value in (
            ("is_maintenance", "TRUE"),
            ("is_maintenance", "true "),
            ("v1_search_result_restaurants_number", "五"),
            ("v1_search_result_restaurants_number", "0"),
            ("minimum_supported_version", "1.2"),
            ("v1_min_backend_log_level", "info"),
            ("dish_category_recommendation_weight_taste", "-1"),
            ("TOOLS_DISH_CATEGORIES_POPULAR_EXCLUDED_CATEGORY_IDS", "Q1, Q2"),
        ):
            with self.subTest(key=key, value=value):
                self.assertEqual(
                    self.refuse(
                        f"INSERT INTO config VALUES ('{key}', '{value}') ON CONFLICT (key) DO UPDATE SET value = excluded.value"
                    ),
                    "config_value_check",
                )
        self.assertEqual(self.refuse("UPDATE prompt_variants SET prompt_text = ' '"), "prompt_variants_prompt_text_check")

    def test_history_keeps_before_and_after_and_cannot_be_rewritten(self) -> None:
        self.run_script("--apply")
        self.cur.execute("UPDATE config SET value = 'true' WHERE key = 'is_maintenance'")
        self.cur.execute("UPDATE config SET value = 'true' WHERE key = 'is_maintenance'")
        self.cur.execute(
            "SELECT before ->> 'value', after ->> 'value', changed_by = current_user FROM static_master_changes"
            " WHERE changed_by <> 'import-static-master'"
        )
        self.assertEqual(self.cur.fetchall(), [("false", "true", True)])
        for statement in (
            "UPDATE static_master_changes SET changed_by = 'x'",
            "DELETE FROM static_master_changes",
            "TRUNCATE static_master_changes",
        ):
            self.assertEqual(self.refuse(statement), "42501")

    def test_outside_roles_cannot_read_or_write(self) -> None:
        """Supabase は新しい表に anon / authenticated の全権限を付ける。同じ状態にしてから migration を流し直して確かめる"""
        self.run_script("--apply")
        names = (*MASTERS, "static_master_changes")
        tables = ", ".join(names)
        self.cur.execute(f"GRANT USAGE ON SCHEMA {SCHEMA} TO anon, authenticated")
        self.cur.execute(f"GRANT ALL ON {tables} TO anon, authenticated")
        self.cur.execute("GRANT ALL ON SEQUENCE static_master_changes_id_seq TO anon, authenticated")
        # 権限が残っていても、行は見えない（RLS）
        for table in names:
            self.assertGreater(self.value(f"SELECT count(*) FROM {table}"), 0)
            self.assertEqual(self.value_as("anon", f"SELECT count(*) FROM {table}"), 0)

        before = self.definitions()
        self.cur.execute(f"SET search_path TO {SCHEMA}, extensions")
        self.cur.execute(MIGRATION.read_text("utf-8"))
        for role in ("anon", "authenticated"):
            for table in names:
                self.assertEqual(self.refuse_as(role, f"SELECT * FROM {table}"), "42501")
                self.assertEqual(self.refuse_as(role, f"DELETE FROM {table}"), "42501")
            self.assertEqual(self.refuse_as(role, "SELECT nextval('static_master_changes_id_seq')"), "42501")
        self.assertEqual(self.definitions(), before)

    def test_account_deletion_can_record_the_removed_role(self) -> None:
        """API は user_roles を消すだけの権限で動く。履歴を書けないと、アカウント削除が丸ごと失敗する"""
        self.run_script("--apply")
        role = "nb_static_master_check"
        self.cur.execute(f"DROP ROLE IF EXISTS {role}")
        self.cur.execute(f"CREATE ROLE {role} NOLOGIN BYPASSRLS IN ROLE app_api_rw")
        try:
            self.cur.execute(f"GRANT USAGE ON SCHEMA {SCHEMA} TO {role}")
            self.assertEqual(
                self.value_as(role, "WITH gone AS (DELETE FROM user_roles RETURNING 1) SELECT count(*) FROM gone"), 1
            )
            self.assertEqual(self.refuse_as(role, "SELECT * FROM static_master_changes"), "42501")
        finally:
            self.cur.execute(f"DROP OWNED BY {role}")
            self.cur.execute(f"DROP ROLE {role}")
        self.assertEqual(
            self.value("SELECT changed_by FROM static_master_changes WHERE table_name = 'user_roles' AND operation = 'DELETE'"),
            role,
        )

    def value_as(self, role: str, statement: str) -> object:
        self.cur.execute(f"SET ROLE {role}")
        try:
            return self.value(statement)
        finally:
            self.cur.execute("RESET ROLE")

    def refuse_as(self, role: str, statement: str) -> str:
        self.cur.execute(f"SET ROLE {role}")
        try:
            return self.refuse(statement)
        finally:
            self.cur.execute("RESET ROLE")

    def definitions(self) -> list[tuple]:
        """表・制約・トリガーの形。流し直しても変わらないことを見る"""
        self.cur.execute(
            "SELECT conrelid::regclass::text, conname, regexp_replace(pg_get_constraintdef(oid), ' NOT VALID$', '')"
            " FROM pg_constraint WHERE conrelid = ANY (%(tables)s::regclass[])"
            " UNION ALL SELECT tgrelid::regclass::text, tgname, pg_get_triggerdef(oid)"
            " FROM pg_trigger WHERE NOT tgisinternal AND tgrelid = ANY (%(tables)s::regclass[])"
            " UNION ALL SELECT attrelid::regclass::text, attname, format_type(atttypid, atttypmod) || attnotnull::text"
            " FROM pg_attribute WHERE attnum > 0 AND NOT attisdropped AND attrelid = ANY (%(tables)s::regclass[])"
            " ORDER BY 1, 2, 3",
            {"tables": [*MASTERS, "static_master_changes"]},
        )
        return self.cur.fetchall()


if __name__ == "__main__":
    unittest.main()
