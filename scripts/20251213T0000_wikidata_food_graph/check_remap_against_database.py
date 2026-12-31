"""本物の Postgres に対して、料理カテゴリの付け替え（9_5）が、店舗の品目・写真・集計・下書きを失わないことを確かめる。

    DATABASE_URL=... python3 scripts/20251213T0000_wikidata_food_graph/check_remap_against_database.py

⚠️ 店・料理・投稿を消して作り直す。**自分用に作った DB にだけ当てること**（localhost 以外は断る）。
BigQuery と GCS には接続しない。
"""

from __future__ import annotations

import json
import os
import pathlib
import sys
import tempfile
import threading
import time
import types
import unittest
import urllib.parse
import uuid
from importlib import import_module
from unittest import mock

import psycopg2

HERE = pathlib.Path(__file__).resolve().parent
sys.path.append(str(HERE))
# 付け替えの処理だけを確かめる。Google のライブラリは入れずに済ませる
for name in ("google", "google.cloud", "google.cloud.bigquery", "google.cloud.storage"):
    sys.modules.setdefault(name, types.ModuleType(name))
sys.modules["google.cloud"].storage = sys.modules["google.cloud.storage"]
sys.modules["google.cloud"].bigquery = sys.modules["google.cloud.bigquery"]
sys.modules["loader_bigquery"] = types.SimpleNamespace(BigQueryLoader=mock.Mock())
remap = import_module("9_5_remap_dish_categories_to_searchable")

DATABASE_URL = os.environ["DATABASE_URL"]
SCHEMA = os.getenv("DB_SCHEMA", "dev")
if (urllib.parse.urlparse(DATABASE_URL).hostname or "localhost") not in ("localhost", "127.0.0.1", "postgres"):
    sys.exit("自分用の DB にだけ当ててください")

PAIR = ("remap_old", "remap_new", "うどん")
USER = "a0000000-0000-0000-0000-0000000000a1"


class RemapTest(unittest.TestCase):
    def setUp(self) -> None:
        self.db = psycopg2.connect(DATABASE_URL)
        self.db.autocommit = True
        self.cur = self.db.cursor()
        self.run_sql(f"SET search_path TO {SCHEMA}, extensions")
        # 処理が確定を忘れたときに、待ち続けずに失敗させる
        self.run_sql("SET lock_timeout = '3s'")
        # 監査の履歴は追記だけなので、トリガーを止めて空にする
        self.run_sql("SET session_replication_role = replica")
        self.run_sql("TRUNCATE restaurants, dish_media, dish_reviews, reactions, users, business.organizations CASCADE")
        self.run_sql("SET session_replication_role = DEFAULT")
        self.run_sql("DELETE FROM dish_categories WHERE id LIKE 'remap\\_%'")
        for category in ("remap_old", "remap_new", "remap_other"):
            self.run_sql(
                "INSERT INTO dish_categories (id, label_en, labels, image_url, tags) VALUES (%s, %s, '{}', '', '{}')", category, category
            )
        self.run_sql("INSERT INTO users (id, username, preferred_locale) VALUES (%s, 'remap_user', 'ja')", USER)
        self.org = self.one("INSERT INTO business.organizations (name, created_by) VALUES ('見本', %s) RETURNING id", USER)
        self.pg = remap.PostgreSQLConnection(DATABASE_URL, SCHEMA)
        self.pg.connect()
        self.done: list[dict] = []

    def tearDown(self) -> None:
        self.pg.close()
        self.db.close()

    # ---- 見本 ----
    def run_sql(self, statement: str, *parameters: object) -> None:
        self.cur.execute(statement, parameters or None)

    def rows(self, statement: str, *parameters: object) -> list[tuple]:
        self.cur.execute(statement, parameters or None)
        return self.cur.fetchall()

    def one(self, statement: str, *parameters: object):
        return self.rows(statement, *parameters)[0][0]

    def shop(self, name: str) -> tuple[str, str]:
        """店舗マスター 1 件と、その認証済みの店舗"""
        restaurant = self.one(
            "INSERT INTO restaurants (google_place_id, name, name_language_code, latitude, longitude) VALUES (%s, %s, 'ja', 35, 139) RETURNING id",
            f"remap-{name}", name,
        )
        return restaurant, self.store(restaurant)

    def store(self, restaurant: str | None, status: str = "verified", posts: list[dict] | None = None) -> str:
        return self.one(
            "INSERT INTO business.stores (organization_id, restaurant_id, display_name, verification_status, draft_links) VALUES (%s, %s, '店', %s, %s) RETURNING id",
            self.org, restaurant, status, json.dumps({"phone": "+81300000000", "posts": posts}) if posts else None,
        )

    def dish(self, restaurant: str, category: str) -> str:
        return self.one("INSERT INTO dishes (restaurant_id, category_id) VALUES (%s, %s) RETURNING id", restaurant, category)

    def item(self, restaurant: str, store: str, dish: str, name: str = "品目") -> str:
        return self.one(
            "INSERT INTO restaurant_menu_items (restaurant_id, owner_store_id, dish_id, name, is_published) VALUES (%s, %s, %s, %s, true) RETURNING id",
            restaurant, store, dish, name,
        )

    def photo(self, dish: str, store: str, path: str, item: str | None = None) -> str:
        media = self.one(
            "INSERT INTO dish_media (dish_id, owner_store_id, media_path, media_type, thumbnail_path, media_processing_status, thumbnail_processing_status, render_type)"
            " VALUES (%s, %s, %s, 'image', %s, 'completed', 'completed', 'stored') RETURNING id", dish, store, path, path,
        )
        if item:
            self.run_sql("INSERT INTO restaurant_menu_item_media (menu_item_id, dish_media_id, kind, linked_by) VALUES (%s, %s, 'photo', %s)", item, media, USER)
        return media

    def post(self, dish: str, content: str) -> str:
        media = self.one(
            "INSERT INTO dish_media (dish_id, media_path, media_type, thumbnail_path, media_processing_status, thumbnail_processing_status, render_type)"
            " VALUES (%s, '', 'video', '', 'completed', 'completed', 'external_embed') RETURNING id", dish,
        )
        self.run_sql(
            "INSERT INTO dish_media_external_embeddings (dish_media_id, dish_id, provider, external_content_id, canonical_url) VALUES (%s, %s, 'instagram', %s, 'https://example.com')",
            media, dish, content,
        )
        return media

    def like(self, media: str) -> None:
        self.run_sql("INSERT INTO dish_media_likes (dish_media_id, user_id) VALUES (%s, %s)", media, USER)

    def apply(self) -> tuple[list[dict], list[dict]]:
        return remap.apply_remap(self.pg, [PAIR], self.done)

    def assert_no_old_category(self) -> None:
        self.assertEqual(self.one("SELECT count(*) FROM dishes WHERE category_id = 'remap_old'"), 0)

    # ---- 確認 ----
    def test_rename_keeps_items_and_photos(self) -> None:
        """付け替え先が無い店: dish の行をそのまま使い、品目・写真・集計が付いていく"""
        restaurant, store = self.shop("改名")
        old = self.dish(restaurant, "remap_old")
        item = self.item(restaurant, store, old)
        media = self.photo(old, store, "a.jpg", item)
        self.run_sql("INSERT INTO ads.daily_metrics (restaurant_id, dish_media_id, date, dish_category_id) VALUES (%s, %s, '2026-12-01', 'remap_old')", restaurant, media)

        self.assertEqual(self.apply(), ([], []))

        self.assertEqual(self.rows("SELECT id, category_id FROM dishes"), [(old, "remap_new")])
        self.assertEqual(self.one("SELECT dish_id FROM restaurant_menu_items"), old)
        self.assertEqual(self.one("SELECT dish_category_id FROM ads.daily_metrics"), "remap_new")

    def test_merge_moves_everything(self) -> None:
        """付け替え先がある店: 写真・SNS の投稿・レビュー・品目がすべて移り、品目と写真の料理が一致する"""
        restaurant, store = self.shop("統合")
        old, new = self.dish(restaurant, "remap_old"), self.dish(restaurant, "remap_new")
        item = self.item(restaurant, store, old)
        photo, post = self.photo(old, store, "a.jpg", item), self.post(old, "P1")
        review = self.one("INSERT INTO dish_reviews (dish_id, comment, original_language_code, rating, user_id) VALUES (%s, '良い', 'ja', 5, %s) RETURNING id", old, USER)

        self.assertEqual(self.apply(), ([], []))

        self.assert_no_old_category()
        self.assertEqual({d for (d,) in self.rows("SELECT dish_id FROM dish_media UNION SELECT dish_id FROM dish_reviews UNION SELECT dish_id FROM restaurant_menu_items UNION SELECT dish_id FROM dish_media_external_embeddings")}, {new})
        self.assertEqual(self.one("SELECT count(*) FROM restaurant_menu_item_media"), 1)
        # 開いたままの編集画面からの保存を、競合として止める
        self.assertEqual(self.one("SELECT lock_no FROM restaurant_menu_items"), 1)
        # 戻すときに使う記録
        self.assertEqual([(r["dish_id"], r["merge_into"], set(r["media"]), r["reviews"], r["items"]) for r in self.done], [(old, new, {photo, post}, [review], [item])])

    def test_same_photo_becomes_one(self) -> None:
        """同じ写真が 2 件集まったら、いいねのある行へまとめる。両方にいいねがあれば、残して一覧に出す"""
        restaurant, store = self.shop("写真")
        old, new = self.dish(restaurant, "remap_old"), self.dish(restaurant, "remap_new")
        a, b = self.item(restaurant, store, old, "大"), self.item(restaurant, store, new, "小")
        kept = self.photo(old, store, "same.jpg", a)
        gone = self.photo(new, store, "same.jpg", b)
        self.like(kept)
        both = [self.photo(old, store, "both.jpg", a), self.photo(new, store, "both.jpg", b)]
        for media in both:
            self.like(media)

        self.assertEqual(self.apply(), ([], []))

        self.assertEqual(self.rows("SELECT id FROM dish_media WHERE deleted_at IS NOT NULL"), [(gone,)])
        self.assertEqual({i for (i,) in self.rows("SELECT menu_item_id FROM restaurant_menu_item_media WHERE dish_media_id = %s", kept)}, {a, b})
        self.assertEqual(self.done[0]["hidden_photos"], [{"hidden": gone, "kept": kept}])
        self.assertEqual(self.done[0]["duplicate_photos_left"], ["both.jpg"])

    def test_same_post_on_both_is_skipped(self) -> None:
        """同じ SNS の投稿が両方にある店は変更せずに一覧へ出し、ほかの店は続ける"""
        blocked, store = self.shop("飛ばす")
        old, new = self.dish(blocked, "remap_old"), self.dish(blocked, "remap_new")
        item = self.item(blocked, store, old)
        first, second = self.post(old, "SAME"), self.post(new, "SAME")
        other, _ = self.shop("続ける")
        self.dish(other, "remap_old")

        skipped, left = self.apply()

        self.assertEqual([(r["restaurant_id"], r["conflicts"]) for r in skipped], [(blocked, [{"provider": "instagram", "content_id": "SAME", "from_media_id": first, "to_media_id": second}])])
        self.assertEqual(left, [])
        self.assertEqual(self.one("SELECT dish_id FROM restaurant_menu_items WHERE id = %s", item), old)
        self.assertEqual(self.rows("SELECT category_id FROM dishes WHERE restaurant_id = %s", other), [("remap_new",)])

    def test_references_without_dish(self) -> None:
        """旧いカテゴリの dish が無い店の集計と、店舗マスターの無い店舗の下書きも付け替える"""
        restaurant, store = self.shop("集計だけ")
        media = self.photo(self.dish(restaurant, "remap_other"), store, "a.jpg")
        self.run_sql("INSERT INTO ads.daily_metrics (restaurant_id, dish_media_id, date, dish_category_id) VALUES (%s, %s, '2026-12-01', 'remap_old')", restaurant, media)
        unlinked = self.store(None, "pending", [{"provider": "instagram", "id": "D1", "url": "u", "category": "remap_old"}])

        self.assertEqual(self.apply(), ([], []))

        self.assertEqual(self.one("SELECT dish_category_id FROM ads.daily_metrics"), "remap_new")
        self.assertEqual(self.one("SELECT draft_links FROM business.stores WHERE id = %s", unlinked), {"phone": "+81300000000", "posts": [{"provider": "instagram", "id": "D1", "url": "u", "category": "remap_new"}]})

    def test_drafts_do_not_overlap(self) -> None:
        """付け替えで重なった下書きは 1 件にし、品目を選んだ方を残す。ほかの投稿と並び順は変えない"""
        restaurant, _ = self.shop("下書き")
        store = self.store(restaurant, "pending")
        item = self.item(restaurant, store, self.dish(restaurant, "remap_old"))
        entry = lambda content, **where: {"provider": "instagram", "id": content, "url": "u", **where}
        posts = [
            entry("A", category="remap_old"), entry("A", category="remap_new"),  # 同じ内容になる
            entry("B", category="remap_old"), entry("B", item=item),  # 品目の料理と同じになる
            entry("C", category="remap_other"),
        ]
        self.run_sql("UPDATE business.stores SET draft_links = %s WHERE id = %s", json.dumps({"posts": posts}), store)

        self.assertEqual(self.apply(), ([], []))

        self.assertEqual(self.one("SELECT draft_links -> 'posts' FROM business.stores WHERE id = %s", store), [posts[1], posts[3], posts[4]])

    def test_commits_per_restaurant_and_finds_target_after_lock(self) -> None:
        """店ごとに確定する。店舗の操作を待つ間に付け替え先が作られたら、それを使う"""
        shops = sorted([self.shop("一"), self.shop("二")])
        for restaurant, store in shops:
            self.item(restaurant, store, self.dish(restaurant, "remap_old"))
        waiting, store = shops[1]
        holder = psycopg2.connect(DATABASE_URL)
        cur = holder.cursor()
        cur.execute(f"SET search_path TO {SCHEMA}")
        cur.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (f"menu-media:{store}",))
        thread = threading.Thread(target=self.apply)
        thread.start()
        try:
            for _ in range(100):
                if self.one("SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted"):
                    break
                time.sleep(0.05)
            else:
                self.fail("店舗の鍵を待っていない")
            self.assertEqual(self.rows("SELECT category_id FROM dishes WHERE restaurant_id = %s", shops[0][0]), [("remap_new",)])
            cur.execute("INSERT INTO dishes (restaurant_id, category_id) VALUES (%s, 'remap_new') RETURNING id", (waiting,))
            created = cur.fetchone()[0]
            holder.commit()
        finally:
            holder.close()
            thread.join(30)
        self.assertEqual(self.rows("SELECT dish_id FROM restaurant_menu_items WHERE restaurant_id = %s", waiting), [(created,)])
        self.assert_no_old_category()

    def test_retries_when_a_store_is_busy(self) -> None:
        """鍵を待つ上限を超えた店は、次の回でやり直す"""
        restaurant, store = self.shop("操作中")
        self.dish(restaurant, "remap_old")
        holder = psycopg2.connect(DATABASE_URL)
        holder.cursor().execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (f"menu-media:{store}",))
        release = lambda *_: holder.commit()
        with mock.patch.object(remap, "LOCK_TIMEOUT", "200ms"), mock.patch.object(remap.logger, "warning", side_effect=release) as warned:
            self.assertEqual(self.apply(), ([], []))
        holder.close()
        self.assertEqual(warned.call_count, 1)
        self.assert_no_old_category()

    def test_repeats_until_nothing_is_left(self) -> None:
        """済んだ店へ旧いカテゴリの品目が複製されても、最後には残らない"""
        done_shop, other = sorted([self.shop("一"), self.shop("二")])
        for restaurant, _ in (done_shop, other):
            self.dish(restaurant, "remap_old")
        original = remap.remap_unit

        def copy_during_second(cur, unit, pair, tables):
            if unit[0] == other[0]:
                self.item(done_shop[0], done_shop[1], self.dish(done_shop[0], "remap_old"), "複製")
            return original(cur, unit, pair, tables)

        with mock.patch.object(remap, "remap_unit", copy_during_second):
            self.assertEqual(self.apply(), ([], []))
        self.assert_no_old_category()
        self.assertEqual(self.one("SELECT d.category_id FROM restaurant_menu_items i JOIN dishes d ON d.id = i.dish_id"), "remap_new")

    def test_without_store_tables(self) -> None:
        """店舗向けの表を適用していない DB でも、これまでどおり付け替える"""
        restaurant, _ = self.shop("表なし")
        old, new = self.dish(restaurant, "remap_old"), self.dish(restaurant, "remap_new")
        self.post(old, "P1")
        with mock.patch.object(remap, "find_store_tables", return_value=set()):
            self.assertEqual(self.apply(), ([], []))
        self.assertEqual(self.rows("SELECT DISTINCT dish_id FROM dish_media"), [(new,)])

    def test_command(self) -> None:
        """コマンド全体: ドライランは何も変えない。残った店があれば失敗で終わり、確定した分の記録は残る"""
        blocked, _ = self.shop("飛ばす")
        self.post(self.dish(blocked, "remap_old"), "SAME")
        self.post(self.dish(blocked, "remap_new"), "SAME")
        other, _ = self.shop("続ける")
        moved = self.dish(other, "remap_old")

        def command(*args: str) -> tuple[int, list[dict]]:
            with tempfile.TemporaryDirectory() as directory, mock.patch.object(
                sys, "argv", ["9_5", "--schema", SCHEMA, "--yes", "--output-dir", directory, *args]
            ), mock.patch.object(remap, "build_remap_pairs", return_value=[PAIR]), mock.patch.object(
                remap, "backup_table_to_gcs", return_value="gs://backup"
            ):
                code = 0
                try:
                    remap.main()
                except SystemExit as stopped:
                    code = stopped.code
                return code, [row for f in pathlib.Path(directory).glob("*.json") for row in json.loads(f.read_text("utf-8"))]

        code, planned = command("--dry-run")
        self.assertEqual((code, len(planned)), (0, 2))
        self.assertEqual(self.one("SELECT count(*) FROM dishes WHERE category_id = 'remap_old'"), 2)
        code, applied = command()
        self.assertEqual((code, [r["dish_id"] for r in applied]), (1, [moved]))

    def test_lock_name_is_the_same_as_api(self) -> None:
        """鍵の名前が API と違うと、鍵を取っていないのと同じになる"""
        api = (HERE.parents[1] / "api/src/v1/business/menus/menu-media.service.ts").read_text("utf-8")
        self.assertIn("pg_advisory_xact_lock(hashtextextended(${`menu-media:${storeId}`}, 0))", api)


if __name__ == "__main__":
    unittest.main()
