#!/usr/bin/env python3
"""店舗が登録した投稿・写真が、API の処理だけで守っている 2 つの規則に反していないかを確認する読み取り専用スクリプト。

どちらも DB の制約では守れない。処理を新しく加えたときに確認を書き忘れても、エラーは出ない。

1. SNS の投稿の登録元（dish_media.added_by_store_id）は、認証済みの店舗だけである。
   認証済みでない店舗の投稿が残ると、別の事業者の操作が、店舗のページの表示に影響する。
2. 品目と写真・投稿の料理が一致しない対応（restaurant_menu_item_media）を、表示に使わない。
   品目の料理を変えても、移す先に同じ写真・投稿がある場合などに、対応の行が残る。一致しない間に使うと、
   写真と異なる料理名と価格が出る。

表示の条件は写さずに、API から書き出したものを読む。
- 店舗の写真が一覧と提案に出る条件（sql/usable_dish_media_conditions.sql）: 同じ条件を「すべての対応」と
  「料理が一致する対応だけ」で実行し、前者だけで表示される写真を違反とする。
- 写真・投稿に品目名と価格を付ける条件（sql/menu_item_of_dish_media.sql）: 条件を満たす品目の料理が、
  写真・投稿の料理と異なる場合を違反とする。

    python scripts/db-checks/assert_store_content.py --schema dev

終了コード: 0 … 違反なし ／ 1 … 違反あり、または確認できない
環境変数: DATABASE_URL … PostgreSQL 接続文字列（必須）
"""

from __future__ import annotations

import argparse
import logging
import os
import sys

import psycopg2

from dish_media_coverage_sql import SQL_DIR, read_exported_condition, usable_dish_media_conditions_sql

logging.basicConfig(level=logging.INFO, format="%(message)s")
logger = logging.getLogger(__name__)

LINK_TABLE = "restaurant_menu_item_media"
MENU_ITEM_CONDITION_PATH = SQL_DIR / "menu_item_of_dish_media.sql"
SHOWN_IDS = 10

# 店舗の行が無い場合も、認証済みと確かめられないため違反とする
UNVERIFIED_POSTS_SQL = """
SELECT dm.id::text
FROM dish_media dm
LEFT JOIN business.stores store ON store.id = dm.added_by_store_id
WHERE dm.added_by_store_id IS NOT NULL AND store.verification_status IS DISTINCT FROM 'verified'
ORDER BY dm.id"""


def mismatched_photos_sql(conditions: str) -> str:
    """料理が一致しない対応だけを理由に表示される、店舗の写真"""
    if LINK_TABLE not in conditions:
        # 条件が別の名前の表を読むと、下の置き換えが働かず、常に「違反なし」になる
        raise ValueError(f"表示の条件が {LINK_TABLE} を読んでいません。この確認を、新しい条件に合わせてください")
    shown = f"SELECT dm.id FROM dish_media dm WHERE dm.owner_store_id IS NOT NULL {conditions}"
    # 同じ名前の WITH を置くと、条件の中の表の名前は、一致する対応だけを指す
    return f"""
SELECT id::text FROM (
  ({shown})
  EXCEPT
  (WITH {LINK_TABLE} AS (
    SELECT link.* FROM {LINK_TABLE} link
    JOIN restaurant_menu_items item ON item.id = link.menu_item_id
    JOIN dish_media media ON media.id = link.dish_media_id AND media.dish_id = item.dish_id
  ) {shown})
) AS found
ORDER BY id"""


def mismatched_names_sql(item_condition: str) -> str:
    """料理が異なる品目の名前と価格が付く、写真・投稿"""
    return f"""
SELECT DISTINCT dm.id::text
FROM dish_media dm
JOIN {LINK_TABLE} rmim ON rmim.dish_media_id = dm.id
JOIN restaurant_menu_items rmi ON rmi.id = rmim.menu_item_id AND ({item_condition})
WHERE dm.deleted_at IS NULL AND rmi.dish_id IS DISTINCT FROM dm.dish_id
ORDER BY 1"""


def find_violations(cur, conditions: str, item_condition: str) -> dict[str, list[str]]:
    found = {}
    for label, statement in (
        ("認証済みでない店舗が登録元の投稿", UNVERIFIED_POSTS_SQL),
        ("品目と料理が一致しないまま表示される写真", mismatched_photos_sql(conditions)),
        ("料理の異なる品目名が付く写真・投稿", mismatched_names_sql(item_condition)),
    ):
        cur.execute(statement)
        found[label] = [row[0] for row in cur.fetchall()]
    return found


def main() -> int:
    parser = argparse.ArgumentParser(description="店舗が登録した投稿・写真の規則を確認する")
    parser.add_argument("--schema", default="dev", help="検査するスキーマ（既定: dev）")
    args = parser.parse_args()
    database_url = os.getenv("DATABASE_URL")
    if not database_url:
        logger.error("❌ DATABASE_URL environment variable is required")
        return 1

    with psycopg2.connect(database_url) as conn:
        conn.set_session(readonly=True)
        with conn.cursor() as cur:
            cur.execute("SELECT set_config('search_path', quote_ident(%s) || ', extensions', false)", (args.schema,))
            try:
                found = find_violations(
                    cur, usable_dish_media_conditions_sql(), read_exported_condition(MENU_ITEM_CONDITION_PATH)
                )
            except (psycopg2.errors.UndefinedTable, psycopg2.errors.UndefinedColumn) as error:
                logger.error("❌ 確認できません。DB の形と、API から書き出した条件が一致していません: %s", error.diag.message_primary)
                return 1

    for label, ids in found.items():
        if ids:
            # 実行のログは公開される。店舗の ID と名前は出さない
            logger.error("❌ %s: %d 件（dish_media.id: %s）", label, len(ids), ", ".join(ids[:SHOWN_IDS]))
        else:
            logger.info("✅ %s: 0 件", label)
    return 1 if any(found.values()) else 0


if __name__ == "__main__":
    sys.exit(main())
