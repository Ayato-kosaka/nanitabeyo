#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
9_5_remap_dish_categories_to_searchable.py

【目的】
#1748 検索から永久に到達できない料理カテゴリで保存された `dishes` を、
同じ日本語ラベルを持つ «検索に出る» カテゴリへ付け替える。

【なぜ必要か】
1 つの表記は 1 つの QID しか持てない。従来の変換表は表記が衝突したとき
Q 番号の小さい方を採っていたため、利用者が入力できるのに検索が決して要求しない QID が
表記を持っていた（例: 表記「焼肉」を Q844466 = 広東料理の焼豚 siu yuk が保持し、
検索が要求する Q2431975 = yakiniku には日本語の「焼肉」が無かった）。

`4_1_generate_variants.py` の修正で **これから保存されるもの**は正しい QID になるが、
**既に保存されたもの**は古い QID のままで、`findDishMediaIds` の
`d.category_id = :category_id` 完全一致に永久にヒットしない。この差を埋める。

【付け替えの決め方】
ハードコードしない。BigQuery から次を満たす対 (from → to) を導出する。

- `from` は `dish_category_features_catalog` に**居ない**（＝検索が要求しない）
- `to` は同じ `label_ja` を持ち、`dish_category_features_catalog` に**居る**
- その `label_ja` に対応する «居る» 側が**ちょうど 1 つ**（曖昧なら付け替えない）

【UNIQUE 制約の扱い】
`dishes` には UNIQUE (restaurant_id, category_id) がある
（infra/supabase/migrations/20251012T0900_add_unique_on_dishes_restaurant_category_and_fix_duplicates.sql）。
同じ店に付け替え先の dish が既にあると単純 UPDATE は落ちるので、その場合は
子（dish_media / dish_reviews / restaurant_menu_items）を既存の dish へ移し、空になった dish を消す。

【店舗向けの表】（#2376。適用していない DB では何もしない）
- 品目（restaurant_menu_items）は、dish と一緒に付け替える。残すと、dish の削除を DB が拒否する。
- 日ごとの集計（ads.daily_metrics）と、下書きの投稿（business.stores.draft_links の posts）は、
  カテゴリの ID を直接持つ。付け替えないと、旧いカテゴリの削除の後に、集計の料理名が空欄になり、
  下書きの投稿は認証の後も登録できない。
- 1 つの dish に同じ店舗の同じ写真が 2 件集まった場合は、1 件にまとめる。いいね・保存・レビューがある行を残す。
  両方にある場合は 2 件のまま残し、一覧に出す。

【確定の単位と鍵】
- 1 つの店ごとに確定する。全体を 1 回で確定すると、店舗の鍵を最後まで持ち続け、別の店への品目の複製と
  互いに待ち合う状態（deadlock）になる。
- 行を変える前に、店舗向け API の写真の操作と同じ鍵（menu-media:<店舗 ID>）を取り、付け替え先の dish は鍵を取った後に探す。
  鍵を待つ間に、店舗の操作で dish が作られることがあるため。
- 店ごとに確定するので、済んだ店へ旧いカテゴリの品目が複製されて残ることがある。旧いカテゴリが無くなるまで繰り返す。

【自動で統合できない店】
同じ SNS の投稿が付け替え元と付け替え先の両方にある店は、変更せずに一覧へ出し、ほかの店を続ける。
残す投稿は人が選ぶ。1 件でも残った場合は、終了コード 1 で終わる。

【使用方法】
# ドライラン（読み取りのみ。件数と衝突を出す）
python3 9_5_remap_dish_categories_to_searchable.py --schema dev --dry-run

# 本実行
python3 9_5_remap_dish_categories_to_searchable.py --schema dev

【環境変数】
- DATABASE_URL: PostgreSQL 接続文字列（必須）

【ロールバック】
本実行は、付け替えた dish の id と元の category_id、統合で移した行の id、非表示にした写真の id を
`--output-dir` のファイルへ残す（dish の一覧は実行ログにも残す）。戻すときはその一覧に限定して逆 UPDATE すること。
一覧に限定するのは、元から付け替え先だった行へ逆写像が波及しないようにするためである。
"""

import sys
import os
import json
import argparse
import logging
from datetime import datetime, timezone
from typing import Dict, List, Optional, Set, Tuple
from pathlib import Path

import psycopg2

sys.path.append(str(Path(__file__).parent))
from loader_bigquery import BigQueryLoader
from sync_common import (
    PostgreSQLConnection, backup_table_to_gcs, GCP_PROJECT, BQ_DATASET
)

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s'
)
logger = logging.getLogger(__name__)

Pair = Tuple[str, str, str]
# 旧いカテゴリが無くなるまで繰り返す回数の上限
MAX_ROUNDS = 5
# 店舗と利用者の操作を待たせすぎないための上限。超えた店は、次の回でやり直す
LOCK_TIMEOUT = "5s"
# 同時に行われた操作とぶつかっただけのもの。取り消して、次の回でやり直す
RETRIABLE = (
    psycopg2.errors.DeadlockDetected,
    psycopg2.errors.LockNotAvailable,
    psycopg2.errors.UniqueViolation,
    psycopg2.errors.ForeignKeyViolation,
)


def build_remap_pairs(loader: BigQueryLoader) -> List[Tuple[str, str, str]]:
    """
    #1748 «検索に出ない QID» → «同じ日本語ラベルで検索に出る QID» の対を導出する。

    曖昧なものは返さない。1 つの label_ja に «検索に出る» 側が 2 つ以上あるときは、
    どちらへ寄せるべきかをこのスクリプトでは決められないので対象から外す
    （黙って片方へ寄せると、直したつもりで別の取り違えを作る）。

    Args:
        loader: BigQueryLoader

    Returns:
        (from_qid, to_qid, label_ja) のリスト
    """
    query = f"""
        WITH searchable AS (
          SELECT DISTINCT item_qid
          FROM `{loader.dataset_ref}.dish_category_features_catalog`
          WHERE item_qid IS NOT NULL
        ),
        labeled AS (
          SELECT c.item_qid, c.label_ja,
                 c.item_qid IN (SELECT item_qid FROM searchable) AS is_searchable
          FROM `{loader.dataset_ref}.dish_category_catalog` c
          WHERE c.label_ja IS NOT NULL AND c.label_ja != ''
        ),
        -- その label_ja で «検索に出る» 側がちょうど 1 つのものだけを対象にする
        unique_targets AS (
          SELECT label_ja, ANY_VALUE(item_qid) AS to_qid
          FROM labeled
          WHERE is_searchable
          GROUP BY label_ja
          HAVING COUNT(DISTINCT item_qid) = 1
        )
        SELECT l.item_qid AS from_qid, t.to_qid, l.label_ja
        FROM labeled l
        JOIN unique_targets t ON t.label_ja = l.label_ja
        WHERE NOT l.is_searchable
        ORDER BY l.label_ja
    """
    rows = list(loader.client.query(query).result())
    pairs = [(r.from_qid, r.to_qid, r.label_ja) for r in rows]
    logger.info(f"Derived {len(pairs)} remap pairs from BigQuery")
    for from_qid, to_qid, label_ja in pairs:
        logger.info(f"  {from_qid} -> {to_qid}  ('{label_ja}')")
    return pairs


def filter_pairs_by_pg_categories(
    pg_conn: PostgreSQLConnection,
    pairs: List[Tuple[str, str, str]]
) -> List[Tuple[str, str, str]]:
    """
    付け替え先が PostgreSQL の `dish_categories` に存在する対だけを残す。

    `dishes.category_id` は `dish_categories.id` への外部キーなので、
    存在しない QID へ付け替えると FK 違反で落ちる。BigQuery のカタログに居ても
    PostgreSQL へまだ同期されていない QID はありうるため、ここで落とす。

    Args:
        pg_conn: PostgreSQL 接続
        pairs: build_remap_pairs の結果

    Returns:
        付け替え先が実在する対だけのリスト
    """
    if not pairs:
        return []

    to_qids = list({to_qid for _, to_qid, _ in pairs})
    pg_conn.cursor.execute(
        "SELECT id FROM dish_categories WHERE id = ANY(%s)", (to_qids,)
    )
    existing = {r[0] for r in pg_conn.cursor.fetchall()}

    kept, dropped = [], []
    for pair in pairs:
        (kept if pair[1] in existing else dropped).append(pair)

    for from_qid, to_qid, label_ja in dropped:
        logger.warning(
            f"[SKIP] 付け替え先が dish_categories に無い: {from_qid} -> {to_qid} ('{label_ja}')"
        )
    logger.info(f"Remap pairs after dish_categories check: {len(kept)} (dropped {len(dropped)})")
    return kept


def find_store_tables(cur) -> Set[str]:
    """
    付け替えの対象になる店舗向けの表のうち、この DB にあるものを返す。

    外部キーの向き先で確かめる。`ads`・`business` はスキーマ名が固定なので、表の有無だけで判断すると、
    別のスキーマの店を指す表まで書き換える。
    """
    cur.execute("""
        SELECT conrelid::regclass::text FROM pg_constraint WHERE contype = 'f' AND (
          (conrelid = to_regclass('restaurant_menu_items') AND confrelid = to_regclass('dishes'))
          OR (conrelid = to_regclass('ads.daily_metrics') AND confrelid = to_regclass('dish_categories'))
          OR (conrelid = to_regclass('business.stores') AND confrelid = to_regclass('restaurants')))
    """)
    tables = {name for (name,) in cur.fetchall()}
    # 下書きの整理は品目も読む。品目の表がまだ無い DB では、下書きも対象にしない
    return tables if "restaurant_menu_items" in tables else tables - {"business.stores"}


def collect_affected(
    pg_conn: PostgreSQLConnection,
    pairs: List[Tuple[str, str, str]]
) -> List[Dict]:
    """
    付け替え対象の dish を、UNIQUE 衝突の有無つきで集める。

    Args:
        pg_conn: PostgreSQL 接続
        pairs: 付け替え対

    Returns:
        [{dish_id, restaurant_id, from_qid, to_qid, label_ja,
          media, reviews, items, merge_into}] のリスト。
        `merge_into` は同じ店に既にある付け替え先 dish の id（無ければ None）
    """
    affected = []
    items = (
        "(SELECT COUNT(*) FROM restaurant_menu_items i WHERE i.dish_id = d.id)"
        if "restaurant_menu_items" in find_store_tables(pg_conn.cursor) else "0"
    )
    for from_qid, to_qid, label_ja in pairs:
        pg_conn.cursor.execute(
            f"""
            SELECT d.id, d.restaurant_id,
                   (SELECT COUNT(*) FROM dish_media dm WHERE dm.dish_id = d.id),
                   (SELECT COUNT(*) FROM dish_reviews dr WHERE dr.dish_id = d.id),
                   (SELECT t.id FROM dishes t
                     WHERE t.restaurant_id = d.restaurant_id AND t.category_id = %s),
                   {items}
            FROM dishes d
            WHERE d.category_id = %s
            ORDER BY d.id
            """,
            (to_qid, from_qid),
        )
        for dish_id, restaurant_id, media, reviews, merge_into, item_count in pg_conn.cursor.fetchall():
            affected.append({
                "dish_id": str(dish_id),
                "restaurant_id": str(restaurant_id),
                "from_qid": from_qid,
                "to_qid": to_qid,
                "label_ja": label_ja,
                "media": media,
                "reviews": reviews,
                "items": item_count,
                "merge_into": str(merge_into) if merge_into else None,
            })
    return affected


def summarize(affected: List[Dict]) -> None:
    """影響範囲を人間が読める形でログへ出す"""
    if not affected:
        logger.info("付け替え対象の dishes はありません")
        return

    by_pair: Dict[str, Dict[str, int]] = {}
    for a in affected:
        key = f"{a['from_qid']} -> {a['to_qid']} ('{a['label_ja']}')"
        agg = by_pair.setdefault(key, {"dishes": 0, "media": 0, "reviews": 0, "items": 0, "merges": 0})
        agg["dishes"] += 1
        agg["media"] += a["media"]
        agg["reviews"] += a["reviews"]
        agg["items"] += a["items"]
        agg["merges"] += 1 if a["merge_into"] else 0

    logger.info("-" * 80)
    logger.info("影響範囲")
    for key, agg in sorted(by_pair.items()):
        logger.info(
            f"  {key}: dishes={agg['dishes']}, media={agg['media']}, "
            f"reviews={agg['reviews']}, items={agg['items']}, UNIQUE衝突（統合が要る）={agg['merges']}"
        )
    total_merges = sum(1 for a in affected if a["merge_into"])
    logger.info(
        f"  合計: dishes={len(affected)}, UNIQUE衝突={total_merges}"
    )
    logger.info("-" * 80)


def find_units(cur, pair: Pair, tables: Set[str]) -> List[Tuple[Optional[str], Optional[str]]]:
    """
    旧いカテゴリが残っている店を (restaurant_id, None) で返す。

    店舗マスターと対応していない申請中の店舗は、下書きだけを持つ。(None, store_id) で返す。
    """
    params = {"from": pair[0], "posts": json.dumps([{"category": pair[0]}])}
    queries = ["SELECT restaurant_id, NULL::uuid FROM dishes WHERE category_id = %(from)s"]
    if "ads.daily_metrics" in tables:
        queries.append("SELECT restaurant_id, NULL FROM ads.daily_metrics WHERE dish_category_id = %(from)s")
    if "business.stores" in tables:
        queries.append("""
            SELECT restaurant_id, CASE WHEN restaurant_id IS NULL THEN id END FROM business.stores
            WHERE draft_links -> 'posts' @> %(posts)s::jsonb""")
    cur.execute(" UNION ".join(queries) + " ORDER BY 1, 2", params)
    return [(str(r) if r else None, str(s) if s else None) for r, s in cur.fetchall()]


def lock_stores(cur, restaurant_id: str, tables: Set[str]) -> List[str]:
    """
    この店の写真・品目を操作する店舗の鍵を、ID の順にすべて取る。

    鍵の名前と順序は店舗向け API（api/src/v1/dish-media/store-media-writes.ts の lockStoreMedia）と同じにする。
    """
    queries = []
    if "restaurant_menu_items" in tables:
        queries.append("SELECT owner_store_id AS id FROM restaurant_menu_items WHERE restaurant_id = %(r)s")
    if "business.stores" in tables:
        queries.append("SELECT id FROM business.stores WHERE restaurant_id = %(r)s")
    if not queries:
        return []
    cur.execute(" UNION ".join(queries) + " ORDER BY 1", {"r": restaurant_id})
    stores = [str(store_id) for (store_id,) in cur.fetchall()]
    for store_id in stores:
        lock_store(cur, store_id)
    return stores


def lock_store(cur, store_id: str) -> None:
    cur.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", (f"menu-media:{store_id}",))


def move_children(cur, table: str, source: str, target: str) -> List[str]:
    """子の行を付け替え先の dish へ移し、移した行の id を返す"""
    # 開いたままの編集画面が、旧いカテゴリを保存し直すことを防ぐため、品目は更新の番号を進める
    bump = ", updated_at = now(), lock_no = lock_no + 1" if table == "restaurant_menu_items" else ""
    cur.execute(f"UPDATE {table} SET dish_id = %s{bump} WHERE dish_id = %s RETURNING id", (target, source))
    return [str(row_id) for (row_id,) in cur.fetchall()]


def merge_same_photos(cur, dish_id: str) -> Tuple[List[Dict], List[str]]:
    """
    1 つの dish に集まった、同じ店舗の同じファイルを 1 件にまとめる。

    Returns:
        (非表示にした写真と残した写真の一覧, どちらも利用されていて 2 件のまま残したファイルの一覧)
    """
    cur.execute("""
        SELECT array_agg(id::text ORDER BY used DESC, id), count(*) FILTER (WHERE used), media_path
        FROM (SELECT m.id, m.owner_store_id, m.media_path,
                EXISTS (SELECT 1 FROM dish_media_likes l WHERE l.dish_media_id = m.id)
                OR EXISTS (SELECT 1 FROM dish_reviews r WHERE r.created_dish_media_id = m.id AND r.deleted_at IS NULL)
                OR EXISTS (SELECT 1 FROM reactions r JOIN users u ON u.id = r.user_id AND u.deleted_at IS NULL
                  WHERE r.target_type = 'dish_media' AND r.target_id = m.id::text AND r.action_type = 'save') AS used
              FROM dish_media m WHERE m.dish_id = %s AND m.owner_store_id IS NOT NULL AND m.deleted_at IS NULL) x
        GROUP BY owner_store_id, media_path HAVING count(*) > 1
    """, (dish_id,))
    hidden, left = [], []
    for ids, used, path in cur.fetchall():
        if used > 1:
            left.append(path)
        for gone in ids[max(used, 1):]:
            cur.execute("""
                UPDATE restaurant_menu_item_media l SET dish_media_id = %(keep)s WHERE dish_media_id = %(gone)s
                  AND NOT EXISTS (SELECT 1 FROM restaurant_menu_item_media k WHERE k.menu_item_id = l.menu_item_id AND k.dish_media_id = %(keep)s)
            """, {"keep": ids[0], "gone": gone})
            cur.execute("DELETE FROM restaurant_menu_item_media WHERE dish_media_id = %s", (gone,))
            cur.execute(
                "UPDATE dish_media SET deleted_at = now(), updated_at = now(), lock_no = lock_no + 1 WHERE id = %s", (gone,)
            )
            hidden.append({"hidden": gone, "kept": ids[0]})
    return hidden, left


def remap_drafts(cur, store_ids: List[str], pair: Pair) -> int:
    """
    下書きの投稿のカテゴリを付け替える。

    付け替えで内容が重なったものは 1 件にする。同じ投稿が、同じ料理で «品目なし» と «品目あり» の両方にある場合は
    «品目あり» だけを残す。両方を残すと、品目から外した投稿が、認証の後に再び表示される。
    """
    cur.execute("""
        UPDATE business.stores s SET draft_links = jsonb_set(s.draft_links, '{posts}', x.posts)
        FROM (
          SELECT b.id, (
            SELECT coalesce(jsonb_agg(q.post ORDER BY q.n), '[]'::jsonb) FROM (
              SELECT r.post, min(r.n) AS n FROM (
                SELECT CASE WHEN e ->> 'category' = %(from)s THEN jsonb_set(e, '{category}', to_jsonb(%(to)s::text)) ELSE e END AS post, n
                FROM jsonb_array_elements(b.draft_links -> 'posts') WITH ORDINALITY t(e, n)) r
              WHERE r.post ->> 'category' IS DISTINCT FROM %(to)s OR NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements(b.draft_links -> 'posts') z
                JOIN restaurant_menu_items i ON i.id = (z ->> 'item')::uuid AND i.deleted_at IS NULL
                JOIN dishes d ON d.id = i.dish_id AND d.category_id = %(to)s
                WHERE z ->> 'id' = r.post ->> 'id' AND z ->> 'provider' = r.post ->> 'provider')
              GROUP BY r.post) q) AS posts
          FROM business.stores b WHERE b.id = ANY(%(stores)s::uuid[]) AND b.draft_links ? 'posts') x
        WHERE s.id = x.id AND s.draft_links -> 'posts' <> x.posts
    """, {"from": pair[0], "to": pair[1], "stores": store_ids})
    return cur.rowcount


def remap_unit(cur, unit: Tuple[Optional[str], Optional[str]], pair: Pair, tables: Set[str]) -> Dict:
    """
    1 つの店の付け替え。確定と取り消しは呼び出し側が行う。

    Returns:
        何をしたか。`conflicts` があるときは自動で統合できない店なので、何も変えていない
    """
    from_qid, to_qid, label_ja = pair
    restaurant_id, store_id = unit
    result: Dict = {"restaurant_id": restaurant_id, "store_id": store_id, "from_qid": from_qid, "to_qid": to_qid,
                    "label_ja": label_ja, "dish_id": None, "merge_into": None}
    cur.execute("SELECT set_config('lock_timeout', %s, true)", (LOCK_TIMEOUT,))
    if restaurant_id is None:
        lock_store(cur, store_id)
        result["drafts"] = remap_drafts(cur, [store_id], pair)
        return result

    stores = lock_stores(cur, restaurant_id, tables)
    # 行を押さえてから移す。押さえないと、移した後に利用者が旧い dish へ投稿し、dish の削除が失敗する
    cur.execute(
        "SELECT category_id, id FROM dishes WHERE restaurant_id = %s AND category_id = ANY(%s) ORDER BY id FOR UPDATE",
        (restaurant_id, [from_qid, to_qid]),
    )
    dishes = {category_id: str(dish_id) for category_id, dish_id in cur.fetchall()}
    source, target = dishes.get(from_qid), dishes.get(to_qid)
    result.update(dish_id=source, merge_into=target if source else None)

    if source and target:
        cur.execute("""
            SELECT a.provider, a.external_content_id, a.dish_media_id::text, b.dish_media_id::text
            FROM dish_media_external_embeddings a JOIN dish_media_external_embeddings b USING (provider, external_content_id)
            WHERE a.dish_id = %s AND b.dish_id = %s ORDER BY 1, 2
        """, (source, target))
        conflicts = cur.fetchall()
        if conflicts:
            result["conflicts"] = [
                dict(zip(("provider", "content_id", "from_media_id", "to_media_id"), row)) for row in conflicts
            ]
            return result
        result["media"] = move_children(cur, "dish_media", source, target)
        result["reviews"] = move_children(cur, "dish_reviews", source, target)
        if "restaurant_menu_items" in tables:
            result["items"] = move_children(cur, "restaurant_menu_items", source, target)
        cur.execute("DELETE FROM dishes WHERE id = %s", (source,))
        if "restaurant_menu_items" in tables:
            result["hidden_photos"], result["duplicate_photos_left"] = merge_same_photos(cur, target)
    elif source:
        cur.execute("UPDATE dishes SET category_id = %s, updated_at = now() WHERE id = %s", (to_qid, source))

    if "ads.daily_metrics" in tables:
        cur.execute(
            "UPDATE ads.daily_metrics SET dish_category_id = %s WHERE restaurant_id = %s AND dish_category_id = %s",
            (to_qid, restaurant_id, from_qid),
        )
        result["metrics"] = cur.rowcount
    if "business.stores" in tables:
        result["drafts"] = remap_drafts(cur, stores, pair)
    return result


def apply_remap(pg_conn: PostgreSQLConnection, pairs: List[Pair], done: List[Dict]) -> Tuple[List[Dict], List[Dict]]:
    """
    店ごとに確定しながら付け替え、旧いカテゴリが無くなるまで繰り返す。

    Args:
        pg_conn: PostgreSQL 接続
        pairs: 付け替え対
        done: 確定した店の記録を加えるリスト。途中で止まっても、そこまでの記録を呼び出し側が残せるようにする

    Returns:
        (自動で統合できない店, 繰り返しても残った店)
    """
    conn, cur = pg_conn.conn, pg_conn.cursor
    tables = find_store_tables(cur)
    skipped: Dict[Tuple, Dict] = {}

    def remaining() -> List[Tuple[Tuple, Pair]]:
        units = [(unit, pair) for pair in pairs for unit in find_units(cur, pair, tables)]
        conn.commit()
        return [(unit, pair) for unit, pair in units if (unit, pair) not in skipped]

    for round_no in range(1, MAX_ROUNDS + 1):
        units = remaining()
        if not units:
            break
        logger.info(f"{round_no} 回目: {len(units)} 店")
        for unit, pair in units:
            try:
                result = remap_unit(cur, unit, pair, tables)
            except RETRIABLE as e:
                conn.rollback()
                logger.warning(f"同時に行われた操作とぶつかったため、次の回でやり直します: {unit} "
                               f"({type(e).__name__} {e.diag.constraint_name or ''})")
                continue
            except Exception:
                conn.rollback()
                raise
            if "conflicts" in result:
                conn.rollback()
                skipped[(unit, pair)] = result
                continue
            conn.commit()
            done.append(result)
    left = [{"restaurant_id": unit[0], "store_id": unit[1], "from_qid": pair[0], "to_qid": pair[1]} for unit, pair in remaining()]
    return list(skipped.values()), left


def report_applied(done: List[Dict], skipped: List[Dict], left: List[Dict]) -> None:
    """本実行の結果と、人が対応するものの一覧をログへ出す"""
    def total(key: str) -> int:
        return sum(len(r.get(key, [])) for r in done)

    logger.info(
        f"✅ Remap done - updated: {sum(1 for r in done if r['dish_id'] and not r['merge_into'])}, "
        f"merged: {sum(1 for r in done if r['merge_into'])}, moved_media: {total('media')}, "
        f"moved_reviews: {total('reviews')}, moved_items: {total('items')}, hidden_photos: {total('hidden_photos')}, "
        f"metrics: {sum(r.get('metrics', 0) for r in done)}, drafts: {sum(r.get('drafts', 0) for r in done)}"
    )
    for r in done:
        for path in r.get("duplicate_photos_left", []):
            logger.warning(f"[要対応] 同じ写真が 2 件残っています。どちらも利用されています: dish={r['merge_into']} {path}")
    for r in skipped:
        for c in r["conflicts"]:
            logger.error(
                f"[要対応] 同じ投稿が両方の料理にあるため、付け替えていません: restaurant={r['restaurant_id']} "
                f"{r['from_qid']} -> {r['to_qid']} {c['provider']}:{c['content_id']} "
                f"dish_media {c['from_media_id']} / {c['to_media_id']}"
            )
    for r in left:
        logger.error(f"[要対応] 旧いカテゴリが残っています。もう一度実行してください: {r}")


def write_report(affected: List[Dict], output_dir: str, dry_run: bool) -> str:
    """
    ロールバックに使える «付け替えた dish の一覧» をファイルへ残す。

    Args:
        affected: 対象の一覧
        output_dir: 出力先ディレクトリ
        dry_run: ドライランか

    Returns:
        書き出したファイルのパス
    """
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    mode = "dryrun" if dry_run else "applied"
    path = f"{output_dir}/remap_dish_categories_{mode}_{timestamp}.json"
    with open(path, "w", encoding="utf-8") as f:
        json.dump(affected, f, ensure_ascii=False, indent=2)
    logger.info(f"Report written: {path}")

    # ⚠️ GitHub Actions から流すとこのファイルは run の終了で消える。
    #    ロールバックに要る «どの dish を どの QID から動かしたか» は
    #    標準出力にも出しておく（Job Summary に残るのはこちらだけ）。
    if affected:
        logger.info("ロールバック用の一覧（dish_id, 元の category_id, 付け替え先, 統合先）:")
        for a in affected:
            if a["dish_id"] is None:
                continue
            logger.info(
                f"  {a['dish_id']}\t{a['from_qid']}\t{a['to_qid']}\t"
                f"{a['merge_into'] or '-'}"
            )

    return path


def main():
    parser = argparse.ArgumentParser(
        description="#1748 検索に出ないカテゴリで保存された dishes を、"
                    "同じ日本語ラベルの検索に出るカテゴリへ付け替える"
    )
    parser.add_argument('--schema', required=True, choices=['public', 'dev'],
                        help='PostgreSQL schema (public または dev)')
    parser.add_argument('--dry-run', action='store_true',
                        help='読み取りのみ。件数と UNIQUE 衝突を出して終わる')
    parser.add_argument('--output-dir', default='/tmp',
                        help='レポートの出力先ディレクトリ')
    parser.add_argument('--yes', action='store_true',
                        help='--schema public の対話確認をスキップする。'
                             'GitHub Actions のような非対話環境では必須'
                             '（input() が EOFError になるため）。dev では効果なし')

    args = parser.parse_args()

    database_url = os.getenv("DATABASE_URL")
    if not database_url:
        logger.error("❌ DATABASE_URL environment variable is required")
        sys.exit(1)

    logger.info("=" * 80)
    logger.info("#1748 Remap dishes.category_id to searchable categories")
    logger.info("=" * 80)
    logger.info(f"Schema: {args.schema}")
    logger.info(f"Dry-run: {args.dry_run}")
    logger.info(f"Project: {GCP_PROJECT}, Dataset: {BQ_DATASET}")

    pg_conn = PostgreSQLConnection(database_url, args.schema)
    if not pg_conn.validate_schema(require_confirmation=not args.yes):
        sys.exit(1)

    loader = BigQueryLoader(GCP_PROJECT, BQ_DATASET)

    try:
        pg_conn.connect()

        pairs = build_remap_pairs(loader)
        pairs = filter_pairs_by_pg_categories(pg_conn, pairs)
        if not pairs:
            logger.info("付け替え対象の組み合わせがありません。終了します")
            return

        affected = collect_affected(pg_conn, pairs)
        summarize(affected)

        if args.dry_run:
            write_report(affected, args.output_dir, True)
            logger.info("[DRY-RUN] 変更は行いません")
            return

        tables = find_store_tables(pg_conn.cursor)
        if not any(find_units(pg_conn.cursor, pair, tables) for pair in pairs):
            logger.info("付け替える行がないので、バックアップも取らずに終了します")
            return

        # 本実行の前に必ずバックアップを取る。取れなければ実行しない
        backup_path = backup_table_to_gcs(pg_conn, "dishes", args.dry_run)
        if not backup_path:
            raise RuntimeError("Backup failed; aborting remap for safety.")
        logger.info(f"✅ Backup completed: {backup_path}")

        done: List[Dict] = []
        try:
            skipped, left = apply_remap(pg_conn, pairs, done)
        finally:
            # 店ごとに確定しているため、途中で止まっても、確定した分の記録を必ず残す
            write_report(done, args.output_dir, False)
        report_applied(done, skipped, left)
        if skipped or left:
            raise RuntimeError(f"旧いカテゴリが残っています（統合できない店 {len(skipped)}、残った店 {len(left)}）")

    except Exception as e:
        logger.error(f"❌ Failed: {e}")
        sys.exit(1)
    finally:
        pg_conn.close()


if __name__ == "__main__":
    main()
