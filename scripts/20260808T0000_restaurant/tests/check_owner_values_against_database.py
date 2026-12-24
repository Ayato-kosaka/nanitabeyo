#!/usr/bin/env python3
"""#2194 店か運営が決めた値を同期が戻さないことを、本物の Postgres とスクリプトの実物で見る。

    scripts/local-business/db.sh clone <自分の DB>
    DATABASE_URL="dbname=<自分の DB> host=/tmp port=55440 user=postgres" python3 <このファイル>

SQL は写さない。スクリプトの関数と SQL をそのまま呼ぶ。
印の列（`locked_columns` / `hidden_at`）が無い DB は、同じトランザクションの中で列を落として作る。
1 件ごとに巻き戻すので、DB には何も残らない。それでも **自分用に作った DB にだけ当てること**。
"""

from __future__ import annotations

import os
import tempfile
import unittest
from datetime import date
from pathlib import Path

import psycopg2

from sync_sql import PIPELINE_DIR, load_script

SCHEMA = os.getenv("DB_SCHEMA", "dev")
sync = load_script(PIPELINE_DIR / "9_1_sync_restaurants.py")
repair = load_script(PIPELINE_DIR / "9_9_repair_overwritten_restaurants.py")

STORE_NAME = "店が決めた名前"
CATALOG = {
    "match_method": "box_unique_strict",
    "name": "取り込みの名前",
    "name_language_code": "ja",
    "latitude": 36.0,
    "longitude": 140.0,
    "image_url": "",
    "address_components_json": "[]",
    "address": "取り込みの住所",
    "country_code": "JP",
    "social_urls_json": "[]",
    "source_names_json": '["overture"]',
    "row_hash": "hash-new",
}


class OwnerValuesTest(unittest.TestCase):
    def setUp(self) -> None:
        self.connection = psycopg2.connect(os.environ["DATABASE_URL"])
        host = self.connection.info.host
        if not (host.startswith("/") or host in ("localhost", "127.0.0.1", "postgres")):
            self.connection.close()
            self.fail("自分用の DB にだけ当ててください")
        self.addCleanup(self.connection.close)
        self.cursor = self.connection.cursor()
        self.cursor.execute(f"SET search_path TO {SCHEMA}, extensions")

    # ---- 用意 ----
    def without_marks(self) -> None:
        """印の列がまだ無い DB にする"""
        self.cursor.execute("ALTER TABLE restaurants DROP COLUMN locked_columns")
        self.cursor.execute("ALTER TABLE restaurant_links DROP COLUMN hidden_at")

    def store(self, place_id: str, **values: object) -> str:
        row = {
            "google_place_id": place_id,
            "name": STORE_NAME,
            "name_language_code": "ja",
            "latitude": 35.0,
            "longitude": 139.0,
            "address": "店が決めた住所",
            "created_by_source": "pipeline",
            "source_row_hash": "hash-old",
            **values,
        }
        return self.insert("restaurants", row, returning="id")

    def link(self, restaurant_id: str, kind: str, value: str, *, hidden: bool = False, source: str = "open_data") -> None:
        row = {"restaurant_id": restaurant_id, "kind": kind, "value": value, "source": source}
        if hidden:
            row["hidden_at"] = "2026-12-01T00:00:00Z"
        self.insert("restaurant_links", row)

    def insert(self, table: str, row: dict, returning: str = "1") -> str:
        self.cursor.execute(
            f"INSERT INTO {table} ({', '.join(row)}) VALUES ({', '.join(['%s'] * len(row))}) RETURNING {returning}",
            list(row.values()),
        )
        return self.cursor.fetchone()[0]

    def run_sync(self, *rows: dict) -> None:
        self.cursor.execute("DROP TABLE IF EXISTS restaurant_sync_staging")
        with tempfile.NamedTemporaryFile(suffix=".csv") as empty:
            sync.load_staging(self.connection, Path(empty.name))
        for index, row in enumerate(rows, start=1):
            seed = {"seed_id": f"aaaaaaaa-0000-4000-8000-{index:012d}"}
            self.insert("restaurant_sync_staging", {**CATALOG, **seed, **row})
        sync.apply_sync(self.connection)

    # ---- 見る ----
    def read(self, place_id: str, *columns: str) -> tuple:
        self.cursor.execute(
            f"SELECT {', '.join(columns)} FROM restaurants WHERE google_place_id = %s", (place_id,)
        )
        return self.cursor.fetchone()

    def links(self, restaurant_id: str) -> set[tuple[str, str]]:
        self.cursor.execute(
            "SELECT kind, value FROM restaurant_links WHERE restaurant_id = %s", (restaurant_id,)
        )
        return set(self.cursor.fetchall())

    def shown_links(self, restaurant_id: str) -> set[tuple[str, str]]:
        self.cursor.execute(
            "SELECT kind, value FROM restaurant_links WHERE restaurant_id = %s AND hidden_at IS NULL",
            (restaurant_id,),
        )
        return set(self.cursor.fetchall())

    # ---- 列 ----
    def test_locked_columns_survive_and_the_rest_is_updated(self) -> None:
        self.store("locked", locked_columns=["name", "latitude", "longitude"])
        self.store("free")
        self.run_sync({"google_place_id": "locked"}, {"google_place_id": "free"})
        columns = ("name", "latitude", "longitude", "address", "country_code", "source_row_hash")
        self.assertEqual(
            (STORE_NAME, 35.0, 139.0, "取り込みの住所", "JP", "hash-new"), self.read("locked", *columns)
        )
        self.assertEqual(
            ("取り込みの名前", 36.0, 140.0, "取り込みの住所", "JP", "hash-new"), self.read("free", *columns)
        )

    def test_every_synced_column_can_be_locked(self) -> None:
        names = [column for column, _ in sync.SYNCED_COLUMNS]
        before = dict.fromkeys(names, None) | {
            "name": STORE_NAME, "name_language_code": "en", "latitude": 35.0, "longitude": 139.0,
            "image_path": "store.jpg", "address": "店が決めた住所", "country_code": "US",
        }  # fmt: skip
        self.assertNotIn(None, before.values(), "同期する列が増えたら、ここの «店の値» も足すこと")
        self.store("all", locked_columns=names, **before)
        self.run_sync({"google_place_id": "all", "image_path": "catalog.jpg"})
        self.assertEqual(tuple(before.values()), self.read("all", *before))

    def test_a_blank_the_store_chose_is_not_filled(self) -> None:
        app = {"created_by_source": "user", "source_row_hash": None, "address": None}
        self.store("blank-locked", locked_columns=["address"], **app)
        self.store("blank-free", **app)
        self.run_sync({"google_place_id": "blank-locked"}, {"google_place_id": "blank-free"})
        self.assertEqual((None, "JP"), self.read("blank-locked", "address", "country_code"))
        self.assertEqual(("取り込みの住所", "JP"), self.read("blank-free", "address", "country_code"))

    def test_a_locked_place_id_is_not_reassigned(self) -> None:
        for number, locks in (1, []), (2, ["google_place_id"]):
            seed = f"aaaaaaaa-0000-4000-8000-{number:012d}"
            self.store(f"old-{number}", source_seed_id=seed, locked_columns=locks)
        override = {"match_method": "manual_override"}
        self.run_sync({"google_place_id": "new-1", **override}, {"google_place_id": "new-2", **override})
        self.assertIsNone(self.read("old-1", "name"))
        self.assertEqual((STORE_NAME,), self.read("old-2", "name"))

    # ---- リンク ----
    def test_a_hidden_link_never_comes_back(self) -> None:
        store = self.store("hidden")
        self.link(store, "website", "https://not-ours.example.com/", hidden=True)
        self.link(store, "phone", "+81300000000", hidden=True)
        catalog = {"google_place_id": "hidden", "website": "https://not-ours.example.com/", "phone": "+81300000000"}
        # 出所に在る → 消える → また現れる
        gone = {"google_place_id": "hidden"}
        for number, row in enumerate((catalog, gone, catalog)):
            self.run_sync({**row, "row_hash": f"hash-{number}"})
            with self.subTest(number):
                self.assertEqual(set(), self.shown_links(store))
                self.assertEqual(2, len(self.links(store)))

    def test_the_same_url_is_not_added_in_another_form(self) -> None:
        store = self.store("forms")
        other = self.store("other-store")
        self.link(store, "website", "http://www.not-ours.example.com/", hidden=True)
        self.link(store, "other", "https://www.instagram.com/not_ours", hidden=True)
        row = {
            "website": "https://not-ours.example.com",
            "social_urls_json": '["https://instagram.com/not_ours/", "https://instagram.com/ours"]',
        }
        self.run_sync({"google_place_id": "forms", **row}, {"google_place_id": "other-store", **row})
        self.assertEqual({("instagram", "https://instagram.com/ours")}, self.shown_links(store))
        self.assertEqual(3, len(self.shown_links(other)), "ほかの店のリンクまで止めている")

    def test_links_nobody_hid_still_follow_the_source(self) -> None:
        store = self.store("follow")
        self.link(store, "phone", "+81311111111")
        self.link(store, "website", "https://owner.example.com", source="owner")
        self.run_sync({"google_place_id": "follow", "phone": "+81322222222"})
        self.assertEqual(
            {("phone", "+81322222222"), ("website", "https://owner.example.com")}, self.shown_links(store)
        )

    def test_a_hidden_website_is_not_crawled(self) -> None:
        crawler = load_script(PIPELINE_DIR / "6_3_crawl_official_site_hours.py")
        sql = crawler.CANDIDATE_SQL.format(
            schema=SCHEMA, only_missing="", near="", order=crawler.ORDER_BY_SEED
        )
        for place_id, hidden in ("crawl", False), ("skip", True):
            self.link(self.store(place_id), "website", f"https://{place_id}.example.com", hidden=hidden)
        for has_marks, expected in (True, {"https://crawl.example.com"}), (
            False, {"https://crawl.example.com", "https://skip.example.com"},
        ):  # fmt: skip
            with self.subTest(has_marks):
                if not has_marks:
                    self.without_marks()
                self.cursor.execute(sql, {"country": "ALL", "seed": "1", "limit": 10})
                self.assertEqual(expected, {url for _, _, url in self.cursor.fetchall()})

    # ---- 印の列がまだ無い DB ----
    def test_a_database_without_the_marks_behaves_as_before(self) -> None:
        self.without_marks()
        store = self.store("before")
        self.link(store, "phone", "+81311111111")
        self.run_sync({"google_place_id": "before", "phone": "+81322222222"})
        self.assertEqual(("取り込みの名前", 36.0), self.read("before", "name", "latitude"))
        self.assertEqual({("phone", "+81322222222")}, self.links(store))

    # ---- 上書きの検知と復元（9_9） ----
    def test_locked_columns_are_not_counted_as_damage(self) -> None:
        backup = {}
        for place_id, locks in ("edited", ["name"]), ("broken", []):
            identifier = self.store(place_id, locked_columns=locks)
            backup[identifier] = self.backup_row(identifier) | {"name": "同期前の名前"}
        damaged = repair.find_damaged(self.connection, backup)
        self.assertEqual([["name"]], [list(entry["diffs"]) for entry in damaged])

        # 同じ行のほかの列が壊れていて復元するときも、決めた列は戻さない
        self.cursor.execute("UPDATE restaurants SET latitude = 0 WHERE google_place_id = 'edited'")
        repair.restore(self.connection, backup, repair.find_damaged(self.connection, backup))
        self.assertEqual((STORE_NAME, 35.0), self.read("edited", "name", "latitude"))
        self.assertEqual(("同期前の名前", 35.0), self.read("broken", "name", "latitude"))

    def test_damage_is_found_without_the_marks(self) -> None:
        self.without_marks()
        identifier = self.store("old-database")
        backup = {identifier: self.backup_row(identifier) | {"name": "同期前の名前"}}
        repair.restore(self.connection, backup, repair.find_damaged(self.connection, backup))
        self.assertEqual(("同期前の名前",), self.read("old-database", "name"))

    # ---- 既存の行の控え（1_2） ----
    def test_the_snapshot_reads_the_current_table(self) -> None:
        self.store("snapshot")
        snapshot = load_script(PIPELINE_DIR / "1_2_import_existing_pg_restaurants.py")
        rows = list(snapshot.iter_restaurants(self.connection, SCHEMA, "run", date(2026, 12, 1)))
        self.assertEqual([("snapshot", STORE_NAME)], [(r["google_place_id"], r["name"]) for r in rows])

    def backup_row(self, identifier: str) -> dict[str, str]:
        """同期前の控え（COPY ... CSV は NULL も空文字も "" で書く）"""
        self.cursor.execute(
            f"SELECT {', '.join(f'{c}::text' for c in repair.DISPLAY_COLUMNS)} FROM restaurants WHERE id = %s",
            (identifier,),
        )
        return dict(zip(repair.DISPLAY_COLUMNS, (value or "" for value in self.cursor.fetchone())))


if __name__ == "__main__":
    unittest.main()
