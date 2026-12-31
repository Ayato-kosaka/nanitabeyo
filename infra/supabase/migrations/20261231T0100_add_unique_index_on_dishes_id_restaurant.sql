-- ==============================================================================
-- 20261231T0100_add_unique_index_on_dishes_id_restaurant.sql
-- #2375 メニューの品目が、同じ店舗の料理だけを指すための索引（外部キーの参照先）
-- ==============================================================================
-- 【理由】外部キー (dish_id, restaurant_id) の参照先には、同じ列の一意の索引が要る。
--   id は主キーのため、(id, restaurant_id) は既存の行でも必ず一意である。
--
-- 【流し方】CONCURRENTLY はトランザクションの中では実行できない。このファイルを BEGIN / COMMIT で囲まず、
--   ほかの変更を加えない。
--
-- 【適用後の確認】scripts/db-checks/assert_index_valid.py --index uq_dishes_id_restaurant
--   途中で失敗した場合は、このファイルをもう一度流す。
--
-- 【既存データへの影響】なし。作成中も dishes への書き込みは止まらない。
--
-- 【ロールバック】DROP INDEX CONCURRENTLY IF EXISTS uq_dishes_id_restaurant;
--   品目の外部キーがこの索引を使い始めた後は、DB が削除を拒否する。その場合は残す。
-- ==============================================================================

-- 作成が途中で失敗すると、無効な索引が残る。IF NOT EXISTS はそれを作成済みと扱い、成功の表示のまま再作成しない。
-- 無効な場合だけ、先に取り除く（有効な索引と、索引が無い場合には、何も実行しない）
SELECT format('DROP INDEX CONCURRENTLY %s', indexrelid::regclass)
FROM pg_index
WHERE indexrelid = to_regclass('uq_dishes_id_restaurant') AND NOT indisvalid
\gexec

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS uq_dishes_id_restaurant ON dishes (id, restaurant_id);
