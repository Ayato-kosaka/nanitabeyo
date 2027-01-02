"""本物の Postgres に対して、店舗の投稿・写真の確認（assert_store_content.py）が違反だけを見つけることを確かめる。

    DATABASE_URL=... python3 scripts/db-checks/check_store_content_against_database.py

⚠️ 店・投稿を消して作り直す。**自分用に作った DB にだけ当てること**（localhost 以外は断る）。
"""

from __future__ import annotations

import os
import subprocess
import sys
import unittest
import urllib.parse
import uuid

import psycopg2

import assert_store_content as target

DATABASE_URL = os.environ["DATABASE_URL"]
SCHEMA = os.getenv("DB_SCHEMA", "dev")
if (urllib.parse.urlparse(DATABASE_URL).hostname or "localhost") not in ("localhost", "127.0.0.1", "postgres"):
    sys.exit("自分用の DB にだけ当ててください")

# 表示の条件の見本。料理の一致を書き忘れた形と、書いた形
FORGOTTEN = """AND EXISTS (
  SELECT 1 FROM restaurant_menu_item_media rmim JOIN restaurant_menu_items rmi ON rmi.id = rmim.menu_item_id
  WHERE rmim.dish_media_id = dm.id AND rmi.is_published)"""
CORRECT = FORGOTTEN.replace("AND rmi.is_published", "AND rmi.dish_id = dm.dish_id AND rmi.is_published")
FORGOTTEN_ITEM = "rmi.is_published"
CORRECT_ITEM = "rmi.dish_id = dm.dish_id AND rmi.is_published"
POSTS, PHOTOS = "認証済みでない店舗が登録元の投稿", "品目と料理が一致しないまま表示される写真"
NAMES = "料理の異なる品目名が付く写真・投稿"
USER = "a0000000-0000-0000-0000-0000000000a2"


class StoreContentTest(unittest.TestCase):
    def setUp(self) -> None:
        self.db = psycopg2.connect(DATABASE_URL)
        self.db.autocommit = True
        self.cur = self.db.cursor()
        self.cur.execute(f"SET search_path TO {SCHEMA}, extensions")
        # 監査の履歴は追記だけなので、トリガーを止めて空にする
        self.cur.execute("SET session_replication_role = replica")
        self.cur.execute("TRUNCATE restaurants, dish_media, users, business.organizations CASCADE")
        self.cur.execute("SET session_replication_role = DEFAULT")
        self.cur.execute("DELETE FROM dish_categories WHERE id LIKE 'content\\_%'")
        self.cur.execute("INSERT INTO users (id, username, preferred_locale) VALUES (%s, 'content_user', 'ja')", (USER,))
        self.org = self.add("business.organizations", name="見本", created_by=USER)
        self.restaurant = self.add(
            "restaurants", google_place_id="content", name="店", name_language_code="ja", latitude=35, longitude=139
        )
        self.dishes = {}
        for name in ("udon", "soba"):
            self.add("dish_categories", id=f"content_{name}", label_en=name, labels="{}", image_url="", tags="{}")
            self.dishes[name] = self.add("dishes", restaurant_id=self.restaurant, category_id=f"content_{name}")
        self.store = self.new_store("verified")
        page = {"restaurant_id": self.restaurant, "owner_store_id": self.store, "is_published": True, "updated_by": USER}
        self.add("restaurant_profiles", "restaurant_id", **page)

    def tearDown(self) -> None:
        self.db.close()

    def add(self, table: str, returning: str = "id", **values: object) -> str:
        marks = ", ".join(["%s"] * len(values))
        self.cur.execute(
            f"INSERT INTO {table} ({', '.join(values)}) VALUES ({marks}) RETURNING {returning}", list(values.values())
        )
        return self.cur.fetchone()[0]

    def new_store(self, status: str) -> str:
        return self.add(
            "business.stores",
            organization_id=self.org, restaurant_id=self.restaurant, display_name="店", verification_status=status,
        )

    def media(self, dish: str, **values: object) -> str:
        stored = {"render_type": "stored", "media_path": "a", "media_type": "image", "thumbnail_path": "a"}
        done = {"media_processing_status": "completed", "thumbnail_processing_status": "completed"}
        return self.add("dish_media", dish_id=self.dishes[dish], **{**stored, **done, **values})

    def post(self, store: str) -> str:
        return self.media("udon", added_by_store_id=store, render_type="external_embed", media_path=None)

    def item(self, dish: str, photo: str, kind: str = "photo", **values: object) -> None:
        item = self.add(
            "restaurant_menu_items",
            **{
                "restaurant_id": self.restaurant, "owner_store_id": self.store, "dish_id": self.dishes[dish],
                "name": "品目", "is_published": True, **values,
            },
        )
        link = {"menu_item_id": item, "dish_media_id": photo, "kind": kind, "linked_by": USER}
        self.add("restaurant_menu_item_media", "menu_item_id", **link)

    def find(self, conditions: str = CORRECT, item_condition: str = CORRECT_ITEM) -> dict[str, list[str]]:
        return target.find_violations(self.cur, conditions, item_condition)

    def test_登録元が認証済みでない投稿だけを見つける(self) -> None:
        self.post(self.store)
        self.media("udon", user_id=USER)
        self.assertEqual(self.find()[POSTS], [])
        wrong = [self.post(self.new_store(status)) for status in ("unverified", "pending", "rejected")]
        wrong.append(self.post(str(uuid.uuid4())))
        self.assertEqual(self.find()[POSTS], sorted(wrong))

    def test_料理が一致しない対応で表示される写真を見つける(self) -> None:
        photo = self.media("udon", owner_store_id=self.store)
        self.item("soba", photo)
        self.assertEqual(self.find(FORGOTTEN)[PHOTOS], [photo])
        self.assertEqual(self.find(CORRECT)[PHOTOS], [])

    def test_一致する品目が非公開の間は_ほかの品目の対応で表示しない(self) -> None:
        photo = self.media("udon", owner_store_id=self.store)
        self.item("soba", photo)
        self.item("udon", photo, is_published=False)
        self.assertEqual(self.find(FORGOTTEN)[PHOTOS], [photo])

    def test_一致する品目でも表示される写真は違反にしない(self) -> None:
        photo = self.media("udon", owner_store_id=self.store)
        self.item("soba", photo)
        self.item("udon", photo)
        self.assertEqual(self.find(FORGOTTEN)[PHOTOS], [])

    def test_料理の異なる品目名が付く写真と投稿を見つける(self) -> None:
        photo = self.media("udon", owner_store_id=self.store)
        post = self.media("udon", user_id=USER)
        for media, kind in ((photo, "photo"), (post, "store_post")):
            self.item("soba", media, kind)
            self.item("udon", media, kind)
        self.assertEqual(self.find(item_condition=FORGOTTEN_ITEM)[NAMES], sorted([photo, post]))
        self.assertEqual(self.find()[NAMES], [])

    def test_条件が対応の表を読まなくなったら止まる(self) -> None:
        with self.assertRaises(ValueError):
            self.find("AND dm.deleted_at IS NULL")

    def test_API_が書き出した条件で実行できる(self) -> None:
        photo = self.media("udon", owner_store_id=self.store)
        self.item("udon", photo)
        self.item("soba", photo, is_published=False)
        mismatched = self.media("udon", owner_store_id=self.store)
        self.item("soba", mismatched)
        script = [sys.executable, target.__file__, "--schema", SCHEMA]
        done = subprocess.run(script, capture_output=True, text=True, env={**os.environ, "DATABASE_URL": DATABASE_URL})
        self.assertEqual(done.returncode, 0, done.stderr)
        self.post(self.new_store("unverified"))
        done = subprocess.run(script, capture_output=True, text=True, env={**os.environ, "DATABASE_URL": DATABASE_URL})
        self.assertEqual(done.returncode, 1)
        self.assertIn(f"{POSTS}: 1 件", done.stderr)


if __name__ == "__main__":
    unittest.main()
