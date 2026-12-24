-- ==============================================================================
-- 20261224T0100_create_restaurant_menus.sql
-- #2194 店が登録するメニュー・写真。画面は店舗向け、データは一般向けの店ページと共通
-- ==============================================================================
-- 【設計】
-- - 店舗マスターの一部なので `restaurants` と同じスキーマに置く（店舗向けだけのデータではない）。
-- - 書けるのは店舗認証を通った店だけ（API で判定）。読むのは一般向けの店ページ・予約ページ・台帳。
-- - 価格は店が入れた表示用の値。会計の正は POS 側で、ここではない。
-- - 公式 SNS 動画とのリンクは、既に投稿として取り込まれた `dish_media` を指す（動画の実体を二重に持たない）。
-- ==============================================================================

CREATE TABLE IF NOT EXISTS restaurant_menus (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id  uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  -- 出す時間帯。NULL は終日
  kind           text NOT NULL DEFAULT 'regular' CHECK (kind IN ('regular', 'lunch', 'dinner', 'drink', 'course', 'seasonal', 'takeout')),
  description    text NULL CHECK (description IS NULL OR char_length(description) <= 1000),
  is_published   boolean NOT NULL DEFAULT false,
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
  kind           text NOT NULL DEFAULT 'interior' CHECK (kind IN ('cover', 'exterior', 'interior', 'food', 'menu', 'staff', 'other')),
  image_path     text NOT NULL,
  width          integer NULL,
  height         integer NULL,
  caption        text NULL CHECK (caption IS NULL OR char_length(caption) <= 200),
  sort_order     integer NOT NULL DEFAULT 0,
  is_published   boolean NOT NULL DEFAULT true,
  uploaded_by    uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_restaurant_photos_restaurant ON restaurant_photos (restaurant_id, kind, sort_order);

-- 店が自分で書く紹介（restaurants の列を増やさず、店が書いたものだけを分けて持つ）
CREATE TABLE IF NOT EXISTS restaurant_profiles (
  restaurant_id   uuid PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE,
  headline        text NULL CHECK (headline IS NULL OR char_length(headline) <= 60),
  description     text NULL CHECK (description IS NULL OR char_length(description) <= 2000),
  access_note     text NULL CHECK (access_note IS NULL OR char_length(access_note) <= 500),
  payment_methods text[] NOT NULL DEFAULT '{}',
  amenities       text[] NOT NULL DEFAULT '{}',
  smoking         text NULL CHECK (smoking IS NULL OR smoking IN ('none', 'separated', 'all', 'heated_only')),
  budget_lunch_amount  bigint NULL CHECK (budget_lunch_amount IS NULL OR budget_lunch_amount >= 0),
  budget_dinner_amount bigint NULL CHECK (budget_dinner_amount IS NULL OR budget_dinner_amount >= 0),
  updated_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  lock_no         integer NOT NULL DEFAULT 0
);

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
