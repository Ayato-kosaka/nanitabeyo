"""本物の Postgres と偽の GitHub に対して `file_pending_reports.py` を最後まで流す。

    DATABASE_URL=... python3 scripts/restaurant-reports/check_against_database.py

報告の «自由入力 / 報告者 / 処理のメモ» にテスト用の値を入れておき、**起票の内容にも、ログにも、
どの経路（下見・起票・失敗）でも 1 度も出てこない**ことを見る。形だけを縛る単体テストでは、
DB のエラー文に行の中身が混ざる経路を見つけられない。

⚠️ 表へ行を足して消す。**自分用に作った DB にだけ当てること**（localhost 以外は断る）。
"""

from __future__ import annotations

import http.server
import json
import os
import pathlib
import subprocess
import sys
import threading
import unittest
import urllib.parse
import uuid

import psycopg2

SCRIPT = pathlib.Path(__file__).resolve().parent / "file_pending_reports.py"
SECRETS = {
    "proposed_value": "テスト用の自由入力 090-0000-0000",
    "resolution_note": "テスト用の処理メモ",
    "reporter_user_id": "99999999-9999-4999-8999-999999999999",
}
DATABASE_URL = os.environ["DATABASE_URL"]
SCHEMA = os.getenv("DB_SCHEMA", "dev")
if urllib.parse.urlparse(DATABASE_URL).hostname not in ("localhost", "127.0.0.1", "postgres"):
    sys.exit("自分用の DB にだけ当ててください")


class FakeGitHub(http.server.BaseHTTPRequestHandler):
    issues: list[dict] = []
    fail_next = False

    def _reply(self, status: int, payload: object) -> None:
        body = json.dumps(payload).encode()
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        page = urllib.parse.parse_qs(urllib.parse.urlparse(self.path).query).get("page", ["1"])[0]
        self._reply(200, self.issues if page == "1" else [])

    def do_POST(self) -> None:
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        issue = {**payload, "number": len(self.issues) + 1}
        self.issues.append(issue)
        self._reply(201, issue)

    def log_message(self, *_args: object) -> None:
        pass


class EndToEndTest(unittest.TestCase):
    def setUp(self) -> None:
        FakeGitHub.issues = []
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeGitHub)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.conn = psycopg2.connect(DATABASE_URL)
        self.conn.autocommit = True
        self.cur = self.conn.cursor()
        self.cur.execute(f"SET search_path TO {SCHEMA}, extensions")
        self.restaurant = str(uuid.uuid4())
        self.cur.execute(
            "INSERT INTO restaurants (id, google_place_id, name, name_language_code, latitude, longitude)"
            " VALUES (%s, %s, 'テスト店', 'ja', 35, 139)",
            (self.restaurant, self.restaurant),
        )
        # 報告者の実在は、この確認の対象ではない（外部キーがある版の表でも動くように外して入れる）
        self.cur.execute("SET session_replication_role = replica")
        for field in ("name", "opening_hours"):
            self.cur.execute(
                "INSERT INTO restaurant_reports"
                " (restaurant_id, reporter_user_id, field, proposed_value, resolution_note)"
                " VALUES (%s, %s, %s, %s, %s)",
                (self.restaurant, SECRETS["reporter_user_id"], field, SECRETS["proposed_value"], SECRETS["resolution_note"]),
            )
        self.cur.execute("SET session_replication_role = DEFAULT")

    def tearDown(self) -> None:
        self.cur.execute("ALTER TABLE restaurant_reports DROP CONSTRAINT IF EXISTS test_block")
        self.cur.execute("DELETE FROM business.stores WHERE restaurant_id = %s", (self.restaurant,))
        self.cur.execute("DELETE FROM restaurants WHERE id = %s", (self.restaurant,))
        self.conn.close()
        self.server.shutdown()
        self.server.server_close()

    def run_script(self, *args: str) -> subprocess.CompletedProcess[str]:
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "--target", "development", "--schema", SCHEMA, "--limit", "10", *args],
            capture_output=True,
            text=True,
            env={
                **os.environ,
                "GITHUB_TOKEN": "dummy",
                "GITHUB_API_URL": f"http://127.0.0.1:{self.server.server_port}",
                "no_proxy": "127.0.0.1",
            },
        )
        # どの経路でも、ログと起票の内容の両方にテスト用の値が出ないこと
        everything = result.stdout + result.stderr + json.dumps(FakeGitHub.issues, ensure_ascii=False)
        for column, value in SECRETS.items():
            self.assertNotIn(value, everything, f"{column} が外へ出ています")
        return result

    def numbers(self) -> list[int | None]:
        self.cur.execute(
            "SELECT github_issue_number FROM restaurant_reports WHERE restaurant_id = %s ORDER BY created_at, id",
            (self.restaurant,),
        )
        return [row[0] for row in self.cur.fetchall()]

    def test_dry_run_writes_nothing(self) -> None:
        self.assertEqual(self.run_script("--dry-run").returncode, 0)
        self.assertEqual((FakeGitHub.issues, self.numbers()), ([], [None, None]))

    def test_files_once_and_never_twice(self) -> None:
        self.assertEqual(self.run_script().returncode, 0)
        self.assertEqual(self.numbers(), [1, 2])
        self.assertTrue(all(issue["title"].startswith("[開発] ") for issue in FakeGitHub.issues))
        self.assertIn(f"FROM {SCHEMA}.restaurant_reports", FakeGitHub.issues[0]["body"])
        # 番号の書き戻しだけが失われた状態から、もう 1 本立てずに復旧する
        self.cur.execute("UPDATE restaurant_reports SET github_issue_number = NULL WHERE restaurant_id = %s", (self.restaurant,))
        self.assertEqual(self.run_script().returncode, 0)
        self.assertEqual((len(FakeGitHub.issues), self.numbers()), (2, [1, 2]))

    def test_contracted_store_waits_and_is_not_identified(self) -> None:
        organization, store = str(uuid.uuid4()), str(uuid.uuid4())
        self.cur.execute(
            "INSERT INTO business.organizations (id, name, created_by) VALUES (%s, 'テスト', %s)",
            (organization, organization),
        )
        self.cur.execute(
            "INSERT INTO business.stores (id, organization_id, display_name, timezone, restaurant_id, verification_status,"
            " verified_at) VALUES (%s, %s, 'テスト店', 'Asia/Tokyo', %s, 'verified', now())",
            (store, organization, self.restaurant),
        )
        self.cur.execute(
            "UPDATE restaurant_reports SET store_id = %s WHERE restaurant_id = %s", (store, self.restaurant)
        )
        self.assertEqual(self.run_script().returncode, 0)
        self.assertEqual(self.numbers(), [None, None])
        self.cur.execute(
            "UPDATE restaurant_reports SET store_answer = 'accepted', store_answered_by = %s, store_answered_at = now()"
            " WHERE restaurant_id = %s AND field = 'name'",
            (organization, self.restaurant),
        )
        self.assertEqual(self.run_script().returncode, 0)
        self.assertEqual(sorted(self.numbers(), key=str), [1, None])
        # 契約の前に届き、店舗がまだ受け取っていない報告も、店舗を特定できる情報を載せない
        self.cur.execute(
            "UPDATE restaurant_reports SET store_id = NULL WHERE restaurant_id = %s AND field <> 'name'",
            (self.restaurant,),
        )
        self.assertEqual(self.run_script().returncode, 0)
        self.assertEqual(sorted(self.numbers(), key=str), [1, 2])
        self.assertNotIn(self.restaurant, json.dumps(FakeGitHub.issues))

    def test_database_error_does_not_leak_the_row(self) -> None:
        # 番号の書き戻しで制約に触れると、Postgres のエラー文には行の中身が全部入る
        self.cur.execute(
            "ALTER TABLE restaurant_reports ADD CONSTRAINT test_block CHECK (github_issue_number IS NULL) NOT VALID"
        )
        result = self.run_script()
        self.assertEqual(result.returncode, 1)
        self.assertIn("23514", result.stderr)


if __name__ == "__main__":
    unittest.main()
