-- 自動生成。手で書かない。
-- 正本: api/src/v1/dish-media/usable-dish-media-filter.ts
-- 書き出し: UPDATE_RESTAURANT_SQL_SNAPSHOT=1 pnpm --filter api exec jest usable-dish-media-filter.spec.snapshot
--
-- dish_media のエイリアスは dm であることが前提（埋め込み先で必ず dm を使う）。
-- WHERE 句の末尾へそのまま連結できるよう、各行が AND で始まる。
AND dm.deleted_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM users u
    WHERE u.id = dm.user_id
      AND u.deleted_at IS NOT NULL
  )
  AND dm.media_processing_status = 'completed'
  AND NOT EXISTS (
    SELECT 1 FROM dish_media_external_embeddings dmee
    WHERE dmee.dish_media_id = dm.id
      AND dmee.playback_status = 'not_playable'
  )
  AND 
  (dm.added_by_store_id IS NULL OR (
    EXISTS (SELECT 1 FROM dishes added_dish
      JOIN restaurant_profiles rp ON rp.restaurant_id = added_dish.restaurant_id
        AND rp.owner_store_id = dm.added_by_store_id
        AND rp.is_published
      WHERE added_dish.id = dm.dish_id)
    AND COALESCE((SELECT bool_or(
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
          AND served.slot <> ALL (rp.paused_slots)))
      FROM restaurant_menu_item_media rmim
      JOIN restaurant_menu_items rmi ON rmi.id = rmim.menu_item_id
        AND rmi.owner_store_id = dm.added_by_store_id
        AND rmi.deleted_at IS NULL
      WHERE rmim.dish_media_id = dm.id), true)))
  AND (dm.owner_store_id IS NULL OR EXISTS (SELECT 1 
    FROM restaurant_menu_item_media rmim
    JOIN restaurant_menu_items rmi ON rmi.id = rmim.menu_item_id
      AND 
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
    WHERE rmim.dish_media_id = dm.id
      AND 
      rmi.is_available
      AND EXISTS (SELECT 1 
        FROM restaurant_profiles rp
        CROSS JOIN unnest(CASE WHEN rmi.serving_slots = '{}' THEN ARRAY['lunch', 'dinner']
          ELSE rmi.serving_slots END) AS served(slot)
        WHERE rp.restaurant_id = rmi.restaurant_id
          AND rp.owner_store_id = rmi.owner_store_id
          AND rp.is_published
          AND served.slot <> ALL (rp.paused_slots)
          AND COALESCE(CASE served.slot WHEN 'lunch' THEN rmi.lunch_sold_out_on
            ELSE rmi.dinner_sold_out_on END < ((now() AT TIME ZONE 'Asia/Tokyo') - interval '5 hours')::date, true))))
