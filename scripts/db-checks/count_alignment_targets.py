#!/usr/bin/env python3
"""20261231T1200（開発環境の旧い表をそろえる migration）が削除する表・列の、現在の行数を数える（読み取り専用）。

適用の前に、対象と件数をオーナーへ示して承認を得るために使う（docs/runbooks/release-store-features.md の B4）。
出力は件数だけとする。店舗名・本文・URL・利用者の ID は読まない（Actions のログは公開される）。
見本の店舗と試用の店舗（scripts/dev-environment/seed）の行と、そのほかの店舗の行を分けて数える。

    script_path: scripts/db-checks/count_alignment_targets.py
    args: --schema public   （開発用のプロジェクトの表は public にある）
"""

from __future__ import annotations

import argparse
import os

SEED_SLUGS = ("mihon-sakaba", "bistro-mihon", "mihon-hall")

# (削除の対象, 表, 店舗の ID を求める式, 追加の条件)
TARGETS = [
    ("表 restaurant_menus の全行", "restaurant_menus", "t.owner_store_id", "true"),
    ("restaurant_menu_sections の全行", "restaurant_menu_sections",
     "(SELECT p.owner_store_id FROM restaurant_menus p WHERE p.id = t.menu_id)", "true"),
    ("restaurant_menu_items の全行", "restaurant_menu_items",
     "(SELECT p.owner_store_id FROM restaurant_menus p WHERE p.id = t.menu_id)", "true"),
    ("restaurant_menu_item_options の全行", "restaurant_menu_item_options",
     "(SELECT p.owner_store_id FROM restaurant_menu_items i JOIN restaurant_menus p ON p.id = i.menu_id WHERE i.id = t.menu_item_id)", "true"),
    ("restaurant_menu_item_media の全行", "restaurant_menu_item_media",
     "(SELECT p.owner_store_id FROM restaurant_menu_items i JOIN restaurant_menus p ON p.id = i.menu_id WHERE i.id = t.menu_item_id)", "true"),
    ("表 restaurant_social_accounts の全行", "restaurant_social_accounts", "t.owner_store_id", "true"),
    ("表 restaurant_featured_media の全行", "restaurant_featured_media", "t.owner_store_id", "true"),
    ("表 restaurant_replies の全行", "restaurant_replies", "t.owner_store_id", "true"),
    ("booking.courses の列 menu_item_id の値", "booking.courses", "t.store_id", "t.menu_item_id IS NOT NULL"),
]

# 削除はしないが、処理の前に確かめる件数
CHECKS = [
    ("restaurant_photos のうち、非公開の「その他」に変わる写真", "SELECT count(*) FROM restaurant_photos WHERE kind IN ('food', 'menu')"),
    ("投稿者の ID がある SNS の投稿", "SELECT count(*) FROM dish_media WHERE render_type = 'external_embed' AND user_id IS NOT NULL"),
]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--schema", default="public", choices=["dev", "public"])
    args = parser.parse_args()

    import psycopg2

    conn = psycopg2.connect(os.environ["DATABASE_URL"])
    conn.set_session(readonly=True, autocommit=True)
    with conn.cursor() as cur:
        cur.execute("SET statement_timeout = '20s'")
        cur.execute(f'SET search_path TO "{args.schema}", extensions')
        print(f"削除の対象の件数（schema={args.schema}）")
        for label, table, store, condition in TARGETS:
            cur.execute("SELECT to_regclass(%s) IS NOT NULL, to_regclass('restaurant_menus') IS NOT NULL", (table,))
            exists, old_shape = cur.fetchone()
            if not exists or (table.startswith("restaurant_menu") and not old_shape):
                print(f"- {label}: 旧い形の表が無い")
                continue
            cur.execute(
                f"SELECT count(*), count(*) FILTER (WHERE x.slug IN %s OR x.place LIKE 'trial-store-%%')"
                f" FROM (SELECT s.slug::text AS slug, r.google_place_id AS place FROM {table} t"
                f" LEFT JOIN business.stores s ON s.id = {store} LEFT JOIN restaurants r ON r.id = s.restaurant_id WHERE {condition}) x",
                (SEED_SLUGS,),
            )
            total, seeded = cur.fetchone()
            print(f"- {label}: {total} 件（見本・試用の店舗 {seeded} 件、そのほか {total - seeded} 件）")
        print("処理の前に確かめる件数")
        for label, sql in CHECKS:
            cur.execute(sql)
            print(f"- {label}: {cur.fetchone()[0]} 件")
    conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
