-- ==============================================================================
-- 20261224T0100_create_restaurant_menus.sql
-- #2194 店が登録するメニュー・写真。画面は店舗向け、データは一般向けの店ページと共通
-- ==============================================================================
-- 【設計】
-- - 店舗マスターの一部なので `restaurants` と同じスキーマに置く（店舗向けだけのデータではない）。
-- - 認証前の店も下書きは書ける。**公開できるのは店舗認証を通った店だけ**（API で判定）。同じ店を名乗る
--   申請は複数ありうるので、行ごとに «どの店が書いたか»（owner_store_id）を持ち、混ざらないようにする。
--   owner_store_id は business.stores.id。店舗マスター側から店舗向けのスキーマへ依存を作らないため、
--   外部キーは張らない。
-- - 一般向けの画面は is_published の行だけを読む。
-- - 価格は店が入れた表示用の値。会計の正は POS 側で、ここではない。
-- - 公式 SNS 動画とのリンクは、既に投稿として取り込まれた `dish_media` を指す（動画の実体を二重に持たない）。
-- ==============================================================================

CREATE TABLE IF NOT EXISTS restaurant_menus (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id  uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  owner_store_id uuid NOT NULL,
  name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  kind           text NOT NULL DEFAULT 'regular' CHECK (kind IN ('regular', 'lunch', 'dinner', 'drink', 'course', 'seasonal', 'takeout')),
  description    text NULL CHECK (description IS NULL OR char_length(description) <= 1000),
  is_published   boolean NOT NULL DEFAULT false,
  -- 公開を予約する時刻。来たら is_published を true にする
  publish_at     timestamptz NULL,
  valid_from     date NULL,
  valid_until    date NULL,
  sort_order     integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  lock_no        integer NOT NULL DEFAULT 0,
  CONSTRAINT restaurant_menus_valid_range_check CHECK (valid_from IS NULL OR valid_until IS NULL OR valid_from <= valid_until)
);
CREATE INDEX IF NOT EXISTS idx_restaurant_menus_restaurant ON restaurant_menus (restaurant_id, sort_order);

CREATE TABLE IF NOT EXISTS restaurant_menu_sections (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  menu_id     uuid NOT NULL REFERENCES restaurant_menus(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  sort_order  integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_restaurant_menu_sections_menu ON restaurant_menu_sections (menu_id, sort_order);

CREATE TABLE IF NOT EXISTS restaurant_menu_items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id    uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  menu_id          uuid NOT NULL REFERENCES restaurant_menus(id) ON DELETE CASCADE,
  section_id       uuid NULL REFERENCES restaurant_menu_sections(id) ON DELETE SET NULL,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  description      text NULL CHECK (description IS NULL OR char_length(description) <= 1000),
  -- 最小通貨単位（円なら円）。時価・応相談は NULL にして price_note で言う
  price_amount     bigint NULL CHECK (price_amount IS NULL OR price_amount >= 0),
  price_currency   char(3) NOT NULL DEFAULT 'JPY',
  price_includes_tax boolean NOT NULL DEFAULT true,
  price_note       text NULL CHECK (price_note IS NULL OR char_length(price_note) <= 50),
  image_path       text NULL,
  allergens        text[] NOT NULL DEFAULT '{}',
  labels           text[] NOT NULL DEFAULT '{}',
  is_signature     boolean NOT NULL DEFAULT false,
  is_available     boolean NOT NULL DEFAULT true,
  -- «今日だけ品切れ»。この日（店の営業日）の間だけ品切れにし、翌日は自動で戻る
  sold_out_on      date NULL,
  -- 一般向けの «料理カテゴリー» との対応。付いていると、その料理で探した人に店の写真で出せる
  dish_category_id text NULL REFERENCES dish_categories(id) ON DELETE SET NULL,
  sort_order       integer NOT NULL DEFAULT 0,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  lock_no          integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_restaurant ON restaurant_menu_items (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_menu ON restaurant_menu_items (menu_id, section_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_category ON restaurant_menu_items (dish_category_id) WHERE dish_category_id IS NOT NULL;

-- 品と投稿（公式 SNS 動画・店の動画）のリンク
CREATE TABLE IF NOT EXISTS restaurant_menu_item_media (
  menu_item_id   uuid NOT NULL REFERENCES restaurant_menu_items(id) ON DELETE CASCADE,
  dish_media_id  uuid NOT NULL REFERENCES dish_media(id) ON DELETE CASCADE,
  sort_order     integer NOT NULL DEFAULT 0,
  linked_by      uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (menu_item_id, dish_media_id)
);
CREATE INDEX IF NOT EXISTS idx_restaurant_menu_item_media_media ON restaurant_menu_item_media (dish_media_id);

-- 店が登録した写真（外観・内観・料理など）
CREATE TABLE IF NOT EXISTS restaurant_photos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id  uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  owner_store_id uuid NOT NULL,
  kind           text NOT NULL DEFAULT 'interior' CHECK (kind IN ('cover', 'exterior', 'interior', 'food', 'menu', 'staff', 'other')),
  image_path     text NOT NULL,
  width          integer NULL,
  height         integer NULL,
  caption        text NULL CHECK (caption IS NULL OR char_length(caption) <= 200),
  sort_order     integer NOT NULL DEFAULT 0,
  is_published   boolean NOT NULL DEFAULT false,
  uploaded_by    uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_restaurant_photos_restaurant ON restaurant_photos (restaurant_id, kind, sort_order);

-- 店が自分で書く紹介（restaurants の列を増やさず、店が書いたものだけを分けて持つ）
CREATE TABLE IF NOT EXISTS restaurant_profiles (
  restaurant_id   uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  owner_store_id  uuid NOT NULL,
  is_published    boolean NOT NULL DEFAULT false,
  headline        text NULL CHECK (headline IS NULL OR char_length(headline) <= 60),
  description     text NULL CHECK (description IS NULL OR char_length(description) <= 2000),
  access_note     text NULL CHECK (access_note IS NULL OR char_length(access_note) <= 500),
  payment_methods text[] NOT NULL DEFAULT '{}',
  amenities       text[] NOT NULL DEFAULT '{}',
  smoking         text NULL CHECK (smoking IS NULL OR smoking IN ('none', 'separated', 'all', 'heated_only')),
  budget_lunch_amount  bigint NULL CHECK (budget_lunch_amount IS NULL OR budget_lunch_amount >= 0),
  budget_dinner_amount bigint NULL CHECK (budget_dinner_amount IS NULL OR budget_dinner_amount >= 0),
  -- 英語などの店名（{"en": "..."}）と、SMS に入れる短い店名
  names           jsonb NOT NULL DEFAULT '{}'::jsonb,
  short_name      text NULL CHECK (short_name IS NULL OR char_length(short_name) <= 20),
  -- ラストオーダー（閉店の何分前か）
  last_order_food_minutes  integer NULL CHECK (last_order_food_minutes IS NULL OR last_order_food_minutes BETWEEN 0 AND 360),
  last_order_drink_minutes integer NULL CHECK (last_order_drink_minutes IS NULL OR last_order_drink_minutes BETWEEN 0 AND 360),
  updated_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  lock_no         integer NOT NULL DEFAULT 0,
  PRIMARY KEY (restaurant_id, owner_store_id)
);
-- 公開できるのは 1 店につき 1 つだけ。引き継ぎのときは、前の持ち主の行を下げてから上げる
CREATE UNIQUE INDEX IF NOT EXISTS uq_restaurant_profiles_published
  ON restaurant_profiles (restaurant_id) WHERE is_published;

-- 臨時の営業時間を 1 日に複数コマ持てるようにする（昼と夜がある店の «大みそかは短縮»）。
-- まだどこからも書かれていない表なので、主キーを組み直しても移す行は無い
ALTER TABLE restaurant_hours_exceptions ADD COLUMN IF NOT EXISTS slot_no smallint NOT NULL DEFAULT 0;
ALTER TABLE restaurant_hours_exceptions DROP CONSTRAINT IF EXISTS restaurant_hours_exceptions_pkey;
ALTER TABLE restaurant_hours_exceptions
  ADD CONSTRAINT restaurant_hours_exceptions_pkey PRIMARY KEY (restaurant_id, source, exception_date, slot_no);

COMMENT ON TABLE restaurant_menus IS '店が登録したメニュー。画面は店舗向け、表示は一般向けの店ページ・予約ページ';
COMMENT ON TABLE restaurant_menu_item_media IS '品と dish_media（公式 SNS 動画など）のリンク。動画の実体は dish_media 側';
COMMENT ON TABLE restaurant_photos IS '店舗認証を通った店が登録した写真。ユーザー投稿の dish_media とは別';
COMMENT ON TABLE restaurant_profiles IS '店が書いた紹介・設備・支払方法。オープンデータ由来の列は restaurants / restaurant_links 側';

ALTER TABLE restaurant_menus ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_menu_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_menu_item_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_profiles ENABLE ROW LEVEL SECURITY;
