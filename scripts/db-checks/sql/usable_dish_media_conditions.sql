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
  AND (dm.owner_store_id IS NULL OR EXISTS (
    SELECT 1 
    FROM restaurant_menu_item_media rmim
    JOIN restaurant_menu_items rmi ON rmi.id = rmim.menu_item_id
      AND rmi.deleted_at IS NULL
      AND NOT rmi.is_hidden
    JOIN restaurant_menus rm ON rm.id = rmi.menu_id
      AND rm.owner_store_id = dm.owner_store_id
      AND rm.is_published
      AND rm.deleted_at IS NULL
    JOIN restaurant_profiles rp ON rp.restaurant_id = rm.restaurant_id
      AND rp.owner_store_id = rm.owner_store_id
      AND rp.is_published
    WHERE rmim.dish_media_id = dm.id
      AND rmi.is_available
      AND (rmi.sold_out_on IS NULL OR rmi.sold_out_on < ((now() AT TIME ZONE 'Asia/Tokyo') - interval '5 hours')::date)
      AND (rm.valid_from IS NULL OR rm.valid_from <= ((now() AT TIME ZONE 'Asia/Tokyo') - interval '5 hours')::date)
      AND (rm.valid_until IS NULL OR rm.valid_until >= ((now() AT TIME ZONE 'Asia/Tokyo') - interval '5 hours')::date)
  ))
