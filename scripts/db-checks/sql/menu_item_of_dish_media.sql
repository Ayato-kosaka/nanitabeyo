-- 自動生成。手で書かない。
-- 正本: api/src/v1/dish-media/store-media.ts（IS_ITEM_OF_DM）
-- 書き出し: UPDATE_RESTAURANT_SQL_SNAPSHOT=1 pnpm --filter api exec jest usable-dish-media-filter.spec.snapshot
--
-- dish_media のエイリアスは dm、restaurant_menu_items のエイリアスは rmi であることが前提。
-- JOIN の ON、または WHERE の AND の後に、そのまま連結する。
rmi.dish_id = dm.dish_id
      AND (dm.owner_store_id IS NULL OR rmi.owner_store_id = dm.owner_store_id)
      AND 
      rmi.is_published
      AND (rmi.listed_from IS NULL OR rmi.listed_from <= ((now() AT TIME ZONE 'Asia/Tokyo') - interval '5 hours')::date)
      AND (rmi.listed_until IS NULL OR rmi.listed_until >= ((now() AT TIME ZONE 'Asia/Tokyo') - interval '5 hours')::date)
      AND EXISTS (SELECT 1 
        FROM restaurant_profiles rp
        CROSS JOIN unnest(CASE WHEN rmi.serving_slots = '{}' THEN ARRAY['lunch', 'dinner']
          ELSE rmi.serving_slots END) AS served(slot)
        WHERE rp.restaurant_id = rmi.restaurant_id
          AND rp.owner_store_id = rmi.owner_store_id
          AND rp.is_published
          AND served.slot <> ALL (rp.paused_slots))
