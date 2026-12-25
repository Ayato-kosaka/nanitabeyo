-- #2194 種データを入れ直す前に、前に入れた分を消す。
-- 会社・店・人・役割・ログイン・端末・同意・監査は残す（消せない表と、オーナーが自分で足したもの）。
-- :organization の 1 社の中だけを消す。ほかの会社の行には触らない。
CREATE TEMP TABLE seed_stores ON COMMIT DROP AS
  SELECT id, restaurant_id FROM business.stores WHERE organization_id = :organization;

DELETE FROM voice.calls WHERE store_id IN (SELECT id FROM seed_stores);
-- 見本の店舗の募集に参加した投稿者。振込は店舗に結び付かないので、報酬の行を消す前に、そこからたどる。
-- 確定の行だけを消して振込の行を残すと、その人の報酬の残高がマイナスになる
CREATE TEMP TABLE seed_creators ON COMMIT DROP AS
  SELECT DISTINCT creator_user_id AS id FROM ads.campaign_posts
  WHERE campaign_id IN (SELECT id FROM ads.campaigns WHERE store_id IN (SELECT id FROM seed_stores));
DELETE FROM notifications WHERE target_table = 'ads_rewards' AND id IN (
  SELECT notification_id FROM notification_recipients WHERE recipient_id IN (SELECT id FROM seed_creators));
DELETE FROM ads.creator_consents WHERE creator_user_id IN (SELECT id FROM seed_creators);
-- 承認前の振込の一覧は報酬から作り直せるので、全体を消す
DELETE FROM ads.payout_items WHERE creator_user_id IN (SELECT id FROM seed_creators)
  OR batch_id IN (SELECT id FROM ads.payout_batches WHERE status = 'draft');
DELETE FROM ads.payout_batches WHERE id NOT IN (SELECT batch_id FROM ads.payout_items);
DELETE FROM ads.reward_ledger WHERE campaign_id IS NULL AND creator_user_id IN (SELECT id FROM seed_creators);
DELETE FROM ads.settlements WHERE campaign_id IN (SELECT id FROM ads.campaigns WHERE store_id IN (SELECT id FROM seed_stores));
DELETE FROM ads.reward_ledger WHERE campaign_id IN (SELECT id FROM ads.campaigns WHERE store_id IN (SELECT id FROM seed_stores));
DELETE FROM ads.daily_metrics WHERE restaurant_id IN (SELECT restaurant_id FROM seed_stores);
DELETE FROM ads.daily_store_metrics WHERE restaurant_id IN (SELECT restaurant_id FROM seed_stores);
DELETE FROM ads.outcome_events WHERE restaurant_id IN (SELECT restaurant_id FROM seed_stores);
DELETE FROM ads.disclosures WHERE campaign_id IN (SELECT id FROM ads.campaigns WHERE store_id IN (SELECT id FROM seed_stores))
  AND dish_media_id IN (SELECT id FROM dish_media WHERE media_path LIKE 'seed/%');
DELETE FROM ads.campaigns WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM ads.coupon_redemptions WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM ads.coupons WHERE store_id IN (SELECT id FROM seed_stores);

-- 模擬の決済事業者の記録。カードには店舗も口座も入っていないので、支払いの行を消す前に、そこからたどる
DELETE FROM payments.provider_events WHERE id IN (
  SELECT 'mock:' || provider_payment_method_id FROM payments.payments WHERE provider = 'mock' AND store_id IN (SELECT id FROM seed_stores));
DELETE FROM payments.provider_events WHERE type = 'mock.object' AND payload ->> 'accountId' = 'acct_mock_seed';
DELETE FROM payments.disputes WHERE payment_id IN (SELECT id FROM payments.payments WHERE store_id IN (SELECT id FROM seed_stores));
DELETE FROM payments.operations WHERE payment_id IN (SELECT id FROM payments.payments WHERE store_id IN (SELECT id FROM seed_stores));
DELETE FROM payments.refunds WHERE payment_id IN (SELECT id FROM payments.payments WHERE store_id IN (SELECT id FROM seed_stores));
DELETE FROM payments.payments WHERE parent_payment_id IS NOT NULL AND store_id IN (SELECT id FROM seed_stores);
DELETE FROM payments.payments WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM payments.reservation_policies WHERE store_id IN (SELECT id FROM seed_stores);

DELETE FROM booking.messages WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.outbox WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.inbox_items WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.waitlist WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.guest_consents WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.reservations WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.change_log WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.client_mutations WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.reservation_events WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.assignment_runs WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.service_days WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.table_blocks WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.staff_sections WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.calendar_overrides WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.declined_requests WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.handover_notes WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.guest_questions WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.entry_links WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.channel_connections WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.message_templates WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.import_jobs WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.table_groups WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.tables WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.duration_rules WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.courses WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.service_periods WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.seat_types WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.areas WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM booking.guests WHERE organization_id = :organization;
DELETE FROM business.staff WHERE store_id IN (SELECT id FROM seed_stores);
DELETE FROM restaurant_news WHERE owner_store_id IN (SELECT id FROM seed_stores);
-- 料理に登録していない写真・動画は、どの画面にも表示されない。料理を消す前に確かめる
UPDATE dish_media SET deleted_at = now(), updated_at = now()
WHERE owner_store_id IN (SELECT id FROM seed_stores) AND deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM restaurant_menu_item_media link WHERE link.dish_media_id = dish_media.id);
DELETE FROM restaurant_menu_items WHERE owner_store_id IN (SELECT id FROM seed_stores);
DELETE FROM restaurant_menu_sections WHERE owner_store_id IN (SELECT id FROM seed_stores);
