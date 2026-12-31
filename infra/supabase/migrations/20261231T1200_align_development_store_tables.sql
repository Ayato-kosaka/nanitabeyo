-- ==============================================================================
-- 20261231T1200_align_development_store_tables.sql
-- #2376 先に旧い形の表を作った開発環境を、20261224T0100・T0200・T0400 の新しい定義にそろえる
-- ==============================================================================
-- 【注意】開発環境では、表・列・行を削除する。戻せない。適用の前に、下の対象を示して承認を得る（CLAUDE.md §6）。
--   空の DB と本番には旧い形の表が無いため、何も変更しない。
--
-- 【削除の対象】
--   1. 表 restaurant_menus（メニュー）
--   2. 表 restaurant_menu_sections・restaurant_menu_items・restaurant_menu_item_options・restaurant_menu_item_media の全行。
--      1 の表がある場合だけ。メニューの下に置いた品目は、新しい形へ移さない
--   3. 表 restaurant_social_accounts（店舗の公式 SNS）、restaurant_featured_media（店舗の掲載投稿）、
--      restaurant_replies（店舗からの返信）
--   4. 列 restaurant_menu_items の menu_id・image_path・is_hidden・sold_out_on・dish_category_id、
--      restaurant_menu_sections の menu_id、booking.courses の menu_item_id
--
-- 【行がある場合の扱い】停止しない。削除の前に行を数え、移した件数と移さない件数を NOTICE で適用のログに残す。
--   新しい形へ移すもの:
--     品目の種類 → 料理（dishes）への参照 / 本日売り切れ → 昼と夜の両方 / 停止した写真 → restaurant_media_stops
--     認証済みで営業中の店舗の SNS → restaurant_links / そのほかの店舗の SNS → business.stores.draft_links
--     店舗が自ら追加したと確かめられる掲載中の投稿 → dish_media.added_by_store_id / レビューへの返信 → dish_review_comments
--     料理・メニューとして登録した店舗の写真（restaurant_photos）→ 種類「その他」の非公開の写真（料理の写真は dish_media に登録する）
--   移さないもの:
--     2 の行、SNS の本人確認の記録、投稿の固定と並び順、投稿への返信、本文が空白だけの返信、コースと品目の対応
--   2 に当たる環境では、適用の後に見本データを登録し直す（scripts/dev-environment/seed.sh）。
--
-- 【流し方】20261224T0000 から 20261231T1100 までを適用した後に流す。不足している場合は、変更の前に停止する。
--   新しい API を適用先の環境へデプロイした後に流す（migrations/README.md の規則 3。適用の前の検査が確かめる）。
--   旧い形の開発環境では、新しい API が必要とする列をこのファイルが作るため、API のデプロイの前の検査が列の不足で停止する。
--   api-deploy.yml を allow_schema_behind=true で実行し、直後にこのファイルを流す（docs/runbooks/release-store-features.md の B4）。
--   その間、開発環境では、メニュー・店舗の SNS・返信と、一般向けの店舗の提案・検索の API が失敗する。
--   全体を 1 つの文にする。途中で失敗した場合は、すべて元に戻る。
--
-- 【ロールバック】無い。旧い形が必要な場合は、以前の版の migration で表をもう一度作り、見本データを登録し直す。
-- ==============================================================================
DO $$
DECLARE
  n bigint; sections bigint; items bigint; options bigint; links bigint; published bigint; drafted bigint; blank bigint;
BEGIN
  IF to_regclass('dish_review_comments') IS NULL OR to_regclass('restaurant_media_stops') IS NULL
    OR to_regclass('restaurant_menu_items') IS NULL OR to_regclass('booking.channel_mappings') IS NULL OR to_regclass('ads.daily_metrics') IS NULL
    OR NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'dish_media'::regclass AND attname = 'added_by_store_id' AND NOT attisdropped) THEN
    RAISE EXCEPTION '先に 20261224T0000 から 20261231T1100 までを適用する';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'restaurant_menu_items'::regclass AND attname = 'dish_id' AND NOT attisdropped) THEN
    RAISE NOTICE 'メニューの表は新しい形である。何も変更しない';
    RETURN;
  END IF;

  -- コース ---------------------------------------------------------------------
  SELECT count(*) INTO n FROM booking.courses WHERE menu_item_id IS NOT NULL;
  RAISE NOTICE 'コースと品目の対応: % 件を削除', n;
  ALTER TABLE booking.courses DROP COLUMN menu_item_id;
  ALTER TABLE booking.reservation_courses
    ADD COLUMN IF NOT EXISTS content text NULL CHECK (content IS NULL OR char_length(content) <= 2000);
  ALTER TABLE booking.channel_mappings DROP CONSTRAINT IF EXISTS channel_mappings_kind_check;
  ALTER TABLE booking.channel_mappings ADD CONSTRAINT channel_mappings_kind_check
    CHECK (kind IN ('table', 'seat_type', 'course', 'media', 'menu_item'));

  -- 日ごとの集計。以前の行の料理カテゴリーは、集計した日の値が分からないため NULL のままとする ----------
  ALTER TABLE ads.daily_metrics ADD COLUMN IF NOT EXISTS dish_category_id text NULL REFERENCES dish_categories(id) ON DELETE SET NULL;

  -- メニュー（1）: 品目をメニューの下に置く形を、行を消して、店舗に直接属する形に改める ----------------
  IF to_regclass('restaurant_menus') IS NOT NULL THEN
    SELECT count(*) INTO n FROM restaurant_menus;
    SELECT count(*) INTO sections FROM restaurant_menu_sections;
    SELECT count(*) INTO items FROM restaurant_menu_items;
    SELECT count(*) INTO options FROM restaurant_menu_item_options;
    SELECT count(*) INTO links FROM restaurant_menu_item_media;
    RAISE NOTICE 'メニュー: % 件、見出し: % 件、品目: % 件、オプション: % 件、写真との対応: % 件を削除', n, sections, items, options, links;
    DELETE FROM restaurant_menu_items;  -- オプションと、写真との対応も消える
    DELETE FROM restaurant_menu_sections;
    ALTER TABLE restaurant_menu_items DROP COLUMN menu_id, DROP COLUMN image_path, DROP COLUMN is_hidden;
    ALTER TABLE restaurant_menu_sections DROP COLUMN menu_id;
    DROP TABLE restaurant_menus;

    ALTER TABLE restaurant_menu_sections
      ADD COLUMN restaurant_id uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      ADD COLUMN owner_store_id uuid NOT NULL,
      ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
      ADD CONSTRAINT uq_restaurant_menu_sections_name UNIQUE (owner_store_id, name);
    ALTER TABLE restaurant_menu_items
      ADD COLUMN owner_store_id uuid NOT NULL,
      ADD COLUMN is_published boolean NOT NULL DEFAULT false,
      ADD COLUMN listed_from date NULL,
      ADD COLUMN listed_until date NULL,
      ADD COLUMN serving_slots text[] NOT NULL DEFAULT '{}',
      ADD CONSTRAINT restaurant_menu_items_deleted_check CHECK (deleted_at IS NULL OR NOT is_published),
      ADD CONSTRAINT restaurant_menu_items_listed_range_check CHECK (listed_from IS NULL OR listed_until IS NULL OR listed_from <= listed_until);
    ALTER TABLE restaurant_menu_item_media
      ADD COLUMN kind text NOT NULL CHECK (kind IN ('photo', 'video', 'store_post', 'author_post'));
    DROP INDEX IF EXISTS idx_restaurant_menu_items_restaurant;  -- 公開中の品目だけの索引として、下でもう一度作る
  END IF;

  -- メニュー（2）: 品目を料理（dishes）に結び付け、売り切れを昼と夜に分ける --------------------------
  ALTER TABLE restaurant_menu_sections ADD CONSTRAINT uq_restaurant_menu_sections_id_owner UNIQUE (id, owner_store_id);
  ALTER TABLE restaurant_menu_items
    ADD COLUMN dish_id uuid NULL,
    ADD COLUMN lunch_price_amount bigint NULL CHECK (lunch_price_amount IS NULL OR lunch_price_amount >= 0),
    ADD COLUMN lunch_sold_out_on date NULL,
    ADD COLUMN dinner_sold_out_on date NULL;

  UPDATE restaurant_menu_items i SET section_id = NULL
    WHERE section_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM restaurant_menu_sections s WHERE s.id = i.section_id AND s.owner_store_id = i.owner_store_id);
  INSERT INTO dishes (restaurant_id, category_id)
    SELECT DISTINCT restaurant_id, dish_category_id FROM restaurant_menu_items WHERE dish_category_id IS NOT NULL
    ON CONFLICT (restaurant_id, category_id) DO NOTHING;
  UPDATE restaurant_menu_items i SET dish_id = d.id FROM dishes d
    WHERE d.restaurant_id = i.restaurant_id AND d.category_id = i.dish_category_id;
  GET DIAGNOSTICS n = ROW_COUNT;
  UPDATE restaurant_menu_items SET is_published = false WHERE is_published AND dish_id IS NULL;
  GET DIAGNOSTICS published = ROW_COUNT;
  RAISE NOTICE '品目: % 件を料理に結び付け、料理の無い % 件を非公開に変更', n, published;
  UPDATE restaurant_menu_items SET lunch_sold_out_on = sold_out_on, dinner_sold_out_on = sold_out_on WHERE sold_out_on IS NOT NULL;
  -- {lunch,lunch} のような重複だけを除く
  UPDATE restaurant_menu_items SET serving_slots = ARRAY(SELECT DISTINCT s FROM unnest(serving_slots) s ORDER BY s DESC)
    WHERE cardinality(serving_slots) <> (SELECT count(DISTINCT s) FROM unnest(serving_slots) s);

  -- 運営が停止した写真は、削除済みのまま品目との対応を残すことで示していた。記録を専用の表へ移し、対応を外す
  INSERT INTO restaurant_media_stops (restaurant_id, owner_store_id, media_path, stopped_at)
    SELECT DISTINCT ON (m.owner_store_id, m.media_path) d.restaurant_id, m.owner_store_id, m.media_path, m.deleted_at
    FROM dish_media m JOIN dishes d ON d.id = m.dish_id
    WHERE m.owner_store_id IS NOT NULL AND m.media_path IS NOT NULL AND m.deleted_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM restaurant_menu_item_media l WHERE l.dish_media_id = m.id)
    ORDER BY m.owner_store_id, m.media_path, m.deleted_at
    ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE '停止した写真の記録: % 件を移動', n;
  DELETE FROM restaurant_menu_item_media l USING dish_media m
    WHERE m.id = l.dish_media_id AND m.owner_store_id IS NOT NULL AND m.deleted_at IS NOT NULL;

  ALTER TABLE restaurant_menu_items
    DROP COLUMN dish_category_id,
    DROP COLUMN sold_out_on,
    DROP CONSTRAINT IF EXISTS restaurant_menu_items_section_id_fkey,
    DROP CONSTRAINT IF EXISTS restaurant_menu_items_serving_slots_check,
    ADD CONSTRAINT restaurant_menu_items_serving_slots_check CHECK (serving_slots <@ ARRAY['lunch', 'dinner']
      AND cardinality(serving_slots) = ('lunch' = ANY (serving_slots))::int + ('dinner' = ANY (serving_slots))::int),
    ADD CONSTRAINT restaurant_menu_items_publish_check CHECK (NOT is_published OR dish_id IS NOT NULL),
    ADD CONSTRAINT restaurant_menu_items_lunch_price_check CHECK (lunch_price_amount IS NULL OR price_amount IS NOT NULL),
    ADD CONSTRAINT restaurant_menu_items_section_fk FOREIGN KEY (section_id, owner_store_id)
      REFERENCES restaurant_menu_sections (id, owner_store_id) ON DELETE SET NULL (section_id),
    ADD CONSTRAINT restaurant_menu_items_dish_fk FOREIGN KEY (dish_id, restaurant_id) REFERENCES dishes (id, restaurant_id);
  ALTER TABLE restaurant_menu_item_options
    ADD COLUMN serving_slot text NULL CHECK (serving_slot IS NULL OR serving_slot IN ('lunch', 'dinner'));
  -- 索引と説明は 20261224T0100 と同じ
  CREATE INDEX IF NOT EXISTS idx_restaurant_menu_sections_owner ON restaurant_menu_sections (owner_store_id, sort_order);
  CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_restaurant ON restaurant_menu_items (restaurant_id) WHERE is_published;
  CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_owner ON restaurant_menu_items (owner_store_id, section_id, sort_order);
  CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_section ON restaurant_menu_items (section_id) WHERE section_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_dish ON restaurant_menu_items (dish_id) WHERE dish_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_restaurant_menu_item_media_media ON restaurant_menu_item_media (dish_media_id);
  CREATE UNIQUE INDEX IF NOT EXISTS uq_restaurant_menu_item_media_video ON restaurant_menu_item_media (menu_item_id) WHERE kind = 'video';
  CREATE UNIQUE INDEX IF NOT EXISTS uq_restaurant_menu_item_media_author ON restaurant_menu_item_media (dish_media_id) WHERE kind = 'author_post';
  COMMENT ON COLUMN restaurant_menu_items.dish_id IS '店舗の料理（dishes）。複数の品目が同じ料理を指してよい。公開に必須';
  COMMENT ON COLUMN restaurant_menu_items.lunch_price_amount IS '昼の店内価格。NULL は「price_amount と同じ」だけを意味する。昼だけ、または夜だけ価格が無い（時価など）場合は、昼と夜を別の品目に分ける。持ち帰り・配達の価格には影響しない';

  -- 店舗紹介と、店舗の写真 -------------------------------------------------------
  ALTER TABLE restaurant_profiles
    ADD COLUMN paused_slots text[] NOT NULL DEFAULT '{}',
    ADD CONSTRAINT restaurant_profiles_paused_slots_check CHECK (paused_slots <@ ARRAY['lunch', 'dinner']
      AND cardinality(paused_slots) = ('lunch' = ANY (paused_slots))::int + ('dinner' = ANY (paused_slots))::int);
  -- 料理・メニュー表の写真は、行と画像を残したまま 「その他」・非公開にする
  ALTER TABLE restaurant_photos DROP CONSTRAINT IF EXISTS restaurant_photos_kind_check;
  UPDATE restaurant_photos SET kind = 'other', is_published = false WHERE kind IN ('food', 'menu');
  GET DIAGNOSTICS n = ROW_COUNT;
  RAISE NOTICE '料理・メニューとして登録した店舗の写真: % 件を「その他」の非公開に変更', n;
  ALTER TABLE restaurant_photos ADD CONSTRAINT restaurant_photos_kind_check CHECK (kind IN ('cover', 'exterior', 'interior', 'staff', 'other'));

  -- 店舗の SNS -------------------------------------------------------------------
  -- 解約済みの店舗と、認証前の店舗の SNS は公開しない。下書きに置き、再開と認証のときに使う
  SELECT count(*) INTO n FROM restaurant_social_accounts;
  INSERT INTO restaurant_links (restaurant_id, kind, value, source)
    SELECT DISTINCT a.restaurant_id, a.platform, a.url, 'owner' FROM restaurant_social_accounts a
    JOIN business.stores s ON s.id = a.owner_store_id AND s.verification_status = 'verified' AND s.status <> 'closed' AND s.restaurant_id = a.restaurant_id
    ON CONFLICT (restaurant_id, kind, value) DO UPDATE SET source = 'owner', hidden_at = NULL, fetched_at = now();
  GET DIAGNOSTICS published = ROW_COUNT;
  SELECT count(*) INTO drafted FROM restaurant_social_accounts a
    JOIN business.stores s ON s.id = a.owner_store_id AND (s.verification_status <> 'verified' OR s.status = 'closed');
  UPDATE business.stores s SET draft_links = coalesce(s.draft_links, '{}'::jsonb) || jsonb_build_object('social', x.list)
    FROM (SELECT a.owner_store_id, jsonb_agg(jsonb_build_object('kind', a.platform, 'url', a.url) ORDER BY a.created_at, a.id) AS list
          FROM restaurant_social_accounts a GROUP BY a.owner_store_id) x
    WHERE s.id = x.owner_store_id AND (s.verification_status <> 'verified' OR s.status = 'closed');
  RAISE NOTICE '店舗の SNS: % 件のうち、連絡先・リンクへ % 件、下書きへ % 件を移動し、旧い表を削除', n, published, drafted;

  -- 店舗の掲載投稿 ---------------------------------------------------------------
  -- 登録元を付けるのは、店舗の SNS のアカウントとの対応があり、保存した利用者がいない、掲載中の投稿だけとする。
  -- SNS の投稿の行には登録者が残らないため、店舗が登録したと確かめられない投稿は 「投稿」のままにする。
  -- 掲載を止めていた投稿に付けると、「店舗が追加」として再び表示される
  SELECT count(*) INTO n FROM restaurant_featured_media;
  UPDATE dish_media m SET added_by_store_id = f.owner_store_id FROM restaurant_featured_media f
    WHERE f.dish_media_id = m.id AND m.added_by_store_id IS NULL AND m.user_id IS NULL AND m.owner_store_id IS NULL AND m.render_type = 'external_embed'
      AND f.is_published AND f.social_account_id IS NOT NULL
      AND EXISTS (SELECT 1 FROM business.stores s WHERE s.id = f.owner_store_id AND s.verification_status = 'verified')
      AND NOT EXISTS (SELECT 1 FROM reactions r WHERE r.target_type = 'dish_media' AND r.target_id = m.id::text AND r.action_type = 'save');
  GET DIAGNOSTICS published = ROW_COUNT;
  RAISE NOTICE '店舗の掲載投稿: % 件のうち % 件に登録元の店舗を付け、旧い表を削除（投稿は残る）', n, published;
  DROP TABLE restaurant_featured_media;
  DROP TABLE restaurant_social_accounts;

  -- 店舗からの返信 ---------------------------------------------------------------
  -- 非公開の返信（店舗が下げたもの、運営が停止したもの）は、削除済みとして移す
  SELECT count(*), count(*) FILTER (WHERE dish_review_id IS NULL), count(*) FILTER (WHERE dish_review_id IS NOT NULL AND body !~ '[^[:space:]\u3000\u00A0\u200B]')
    INTO n, links, blank FROM restaurant_replies;
  INSERT INTO dish_review_comments (id, dish_review_id, owner_store_id, body, written_by, deleted_at, created_at, updated_at)
    SELECT id, dish_review_id, owner_store_id, body, written_by, CASE WHEN NOT is_published THEN updated_at END, created_at, updated_at
    FROM restaurant_replies WHERE dish_review_id IS NOT NULL AND body ~ '[^[:space:]\u3000\u00A0\u200B]'
    ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS published = ROW_COUNT;
  RAISE NOTICE '店舗からの返信: % 件のうち % 件をレビューへのコメントへ移動（投稿への返信 % 件、空白だけの返信 % 件は移動しない）し、旧い表を削除', n, published, links, blank;
  DROP TABLE restaurant_replies;
END $$;
