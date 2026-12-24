-- ==============================================================================
-- 20261224T0100_create_restaurant_menus.sql
-- #2194 店が登録するメニュー・写真・紹介・公式 SNS・お知らせ・返信。
-- 画面は店舗向け、データは一般向けの店ページと共通
-- ==============================================================================
-- 【設計】
-- - 店舗マスターの一部なので `restaurants` と同じスキーマに置く（店舗向けだけのデータではない）。
-- - 認証前の店も下書きは書ける。**公開できるのは店舗認証を通った店だけ**（API で判定）。同じ店を名乗る
--   申請は複数ありうるので、行ごとに «どの店が書いたか»（owner_store_id）を持ち、混ざらないようにする。
--   owner_store_id は business.stores.id。店舗マスター側から店舗向けのスキーマへ依存を作らないため、
--   外部キーは張らない。
-- - 一般向けの画面は is_published の行だけを読む。
-- - 価格は店が入れた表示用の値。会計の正は POS 側で、ここではない。税率は payments.tax_rates から引き、
--   «店内 / 持ち帰り / 配達» と «酒か» で決まる（店に税率を選ばせない）。
-- - 言語ごとの文は translations に {"en": {"name": "", "description": ""}} の形で持つ。日本語は列が正。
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
  translations   jsonb NOT NULL DEFAULT '{}'::jsonb,
  sort_order     integer NOT NULL DEFAULT 0,
  -- 消したものを戻せるよう、フラグだけを付ける。戻せる期間が過ぎたら行ごと消す
  deleted_at     timestamptz NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  lock_no        integer NOT NULL DEFAULT 0,
  CONSTRAINT restaurant_menus_deleted_check CHECK (deleted_at IS NULL OR NOT is_published),
  CONSTRAINT restaurant_menus_valid_range_check CHECK (valid_from IS NULL OR valid_until IS NULL OR valid_from <= valid_until)
);
CREATE INDEX IF NOT EXISTS idx_restaurant_menus_restaurant ON restaurant_menus (restaurant_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_restaurant_menus_owner ON restaurant_menus (owner_store_id, sort_order);
-- 時刻が来た公開の予約を拾う
CREATE INDEX IF NOT EXISTS idx_restaurant_menus_publish_at ON restaurant_menus (publish_at) WHERE publish_at IS NOT NULL AND NOT is_published;

CREATE TABLE IF NOT EXISTS restaurant_menu_sections (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  menu_id     uuid NOT NULL REFERENCES restaurant_menus(id) ON DELETE CASCADE,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  translations jsonb NOT NULL DEFAULT '{}'::jsonb,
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
  -- 最小通貨単位（円なら円）。時価・応相談は NULL にして price_note で言う。
  -- price_amount は店内の値段。持ち帰り・配達は、扱わないなら NULL
  price_amount     bigint NULL CHECK (price_amount IS NULL OR price_amount >= 0),
  takeout_price_amount  bigint NULL CHECK (takeout_price_amount IS NULL OR takeout_price_amount >= 0),
  delivery_price_amount bigint NULL CHECK (delivery_price_amount IS NULL OR delivery_price_amount >= 0),
  price_currency   char(3) NOT NULL DEFAULT 'JPY',
  -- 3 つの値段に共通。false なら、客に見せるときに税込へ直す
  price_includes_tax boolean NOT NULL DEFAULT true,
  -- 酒は持ち帰りでも税率が変わらない
  is_alcohol       boolean NOT NULL DEFAULT false,
  price_note       text NULL CHECK (price_note IS NULL OR char_length(price_note) <= 50),
  image_path       text NULL,
  -- 空の一覧だけでは «入っていない» と «まだ調べていない» を区別できず、客の命に関わる。
  -- 店が確かめるまで unchecked のままにし、客には «お店に確認してください» と出す
  allergen_status  text NOT NULL DEFAULT 'unchecked' CHECK (allergen_status IN ('unchecked', 'none', 'listed')),
  allergens        text[] NOT NULL DEFAULT '{}',
  -- 使っていないが、同じ厨房で扱っている
  may_contain      text[] NOT NULL DEFAULT '{}',
  allergen_checked_at timestamptz NULL,
  labels           text[] NOT NULL DEFAULT '{}',
  is_signature     boolean NOT NULL DEFAULT false,
  -- 店が戻すまで売り切れ（客には薄く出す）
  is_available     boolean NOT NULL DEFAULT true,
  -- «今日だけ品切れ»。この日（店の営業日）の間だけ品切れにし、翌日は自動で戻る
  sold_out_on      date NULL,
  -- 客に出さない
  is_hidden        boolean NOT NULL DEFAULT false,
  -- 出す時間（0:00 からの分。翌日にまたぐときは 1440 を超える）。NULL は営業中ずっと
  serve_from_minute  integer NULL CHECK (serve_from_minute IS NULL OR serve_from_minute BETWEEN 0 AND 2160),
  serve_until_minute integer NULL CHECK (serve_until_minute IS NULL OR serve_until_minute BETWEEN 0 AND 2160),
  translations     jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- 一般向けの «料理カテゴリー» との対応。付いていると、その料理で探した人に店の写真で出せる
  dish_category_id text NULL REFERENCES dish_categories(id) ON DELETE SET NULL,
  sort_order       integer NOT NULL DEFAULT 0,
  deleted_at       timestamptz NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  lock_no          integer NOT NULL DEFAULT 0,
  CONSTRAINT restaurant_menu_items_allergen_check CHECK (
    (allergen_status = 'listed') = (cardinality(allergens) + cardinality(may_contain) > 0)
    AND (allergen_status = 'unchecked') = (allergen_checked_at IS NULL)),
  CONSTRAINT restaurant_menu_items_serve_check CHECK (
    (serve_from_minute IS NULL) = (serve_until_minute IS NULL) AND (serve_from_minute IS NULL OR serve_from_minute < serve_until_minute))
);
CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_restaurant ON restaurant_menu_items (restaurant_id);
CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_menu ON restaurant_menu_items (menu_id, section_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_category ON restaurant_menu_items (dish_category_id) WHERE dish_category_id IS NOT NULL;

-- 大きさ（並・大）と、追加（のせる・替える）
CREATE TABLE IF NOT EXISTS restaurant_menu_item_options (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  menu_item_id       uuid NOT NULL REFERENCES restaurant_menu_items(id) ON DELETE CASCADE,
  -- size: どれか 1 つ / addition: いくつでも
  kind               text NOT NULL CHECK (kind IN ('size', 'addition')),
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  -- 品の値段との差。小盛りは負になる。税の扱いは品と同じ
  price_delta_amount bigint NOT NULL DEFAULT 0,
  translations       jsonb NOT NULL DEFAULT '{}'::jsonb,
  sort_order         integer NOT NULL DEFAULT 0,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_restaurant_menu_item_options_item ON restaurant_menu_item_options (menu_item_id, kind, sort_order);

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

-- 店の公式 SNS のアカウント。«この投稿は店の公式か» はこの表で決める
CREATE TABLE IF NOT EXISTS restaurant_social_accounts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id       uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  owner_store_id      uuid NOT NULL,
  platform            text NOT NULL CHECK (platform IN ('instagram', 'tiktok', 'youtube', 'x', 'facebook', 'line')),
  handle              text NOT NULL CHECK (char_length(handle) BETWEEN 1 AND 100),
  url                 text NOT NULL CHECK (url ~ '^https://'),
  -- 相手の側の ID。名前（handle）は変えられるので、分かっていればこちらで突き合わせる
  external_account_id text NULL,
  -- 店のアカウントだと確かめた時刻。NULL の間は «公式» のアイコンを表示しない
  verified_at         timestamptz NULL,
  verified_by         text NULL CHECK (verified_by IS NULL OR verified_by IN ('login', 'profile_code', 'operator')),
  created_by          uuid NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT restaurant_social_accounts_verified_check CHECK ((verified_at IS NULL) = (verified_by IS NULL)),
  CONSTRAINT uq_restaurant_social_accounts_owner UNIQUE (owner_store_id, platform, handle)
);
CREATE INDEX IF NOT EXISTS idx_restaurant_social_accounts_restaurant ON restaurant_social_accounts (restaurant_id);
-- 系列の店が 1 つのアカウントを共有することがあるので、一意にはしない
CREATE INDEX IF NOT EXISTS idx_restaurant_social_accounts_handle
  ON restaurant_social_accounts (platform, lower(handle)) WHERE verified_at IS NOT NULL;

-- 店が自分のページに並べる投稿。公式の投稿と、上に固定した投稿（客の投稿でもよい）
CREATE TABLE IF NOT EXISTS restaurant_featured_media (
  owner_store_id    uuid NOT NULL,
  dish_media_id     uuid NOT NULL REFERENCES dish_media(id) ON DELETE CASCADE,
  restaurant_id     uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  -- 入っていれば店の公式の投稿。客の投稿は NULL
  social_account_id uuid NULL REFERENCES restaurant_social_accounts(id) ON DELETE SET NULL,
  -- 上に固定する順。NULL は固定しない
  pinned_order      smallint NULL CHECK (pinned_order IS NULL OR pinned_order BETWEEN 0 AND 9),
  is_published      boolean NOT NULL DEFAULT false,
  added_by          uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (owner_store_id, dish_media_id)
);
CREATE INDEX IF NOT EXISTS idx_restaurant_featured_media_restaurant
  ON restaurant_featured_media (restaurant_id, pinned_order) WHERE is_published;
CREATE INDEX IF NOT EXISTS idx_restaurant_featured_media_media ON restaurant_featured_media (dish_media_id);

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
CREATE INDEX IF NOT EXISTS idx_restaurant_photos_owner ON restaurant_photos (owner_store_id, kind, sort_order);

-- 店が自分で書く紹介（restaurants の列を増やさず、店が書いたものだけを分けて持つ）
CREATE TABLE IF NOT EXISTS restaurant_profiles (
  restaurant_id   uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  owner_store_id  uuid NOT NULL,
  is_published    boolean NOT NULL DEFAULT false,
  headline        text NULL CHECK (headline IS NULL OR char_length(headline) <= 60),
  description     text NULL CHECK (description IS NULL OR char_length(description) <= 2000),
  access_note     text NULL CHECK (access_note IS NULL OR char_length(access_note) <= 500),
  payment_methods text[] NOT NULL DEFAULT '{}',
  -- 有る・無いだけの設備（Wi-Fi・テラスなど）。値の一覧は shared が正
  amenities       text[] NOT NULL DEFAULT '{}',
  -- 検索で絞り込むもの。NULL は «店がまだ答えていない»（無いとは出さない）
  has_private_room  boolean NULL,
  can_private_hire  boolean NULL,
  has_parking       boolean NULL,
  welcomes_children boolean NULL,
  smoking         text NULL CHECK (smoking IS NULL OR smoking IN ('none', 'separated', 'all', 'heated_only')),
  budget_lunch_amount  bigint NULL CHECK (budget_lunch_amount IS NULL OR budget_lunch_amount >= 0),
  budget_dinner_amount bigint NULL CHECK (budget_dinner_amount IS NULL OR budget_dinner_amount >= 0),
  -- 数や文で答えるもの（席数・駐車場の台数・席料・服装・開業日など）。形は shared の zod が正。
  -- 上の列にあるものを重ねて入れない
  facts           jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- 言語ごとの文 {"en": {"name": "", "headline": "", "description": "", "access_note": ""}}。
  -- name は店名の訳。日本語の店名の正は restaurants.name
  translations    jsonb NOT NULL DEFAULT '{}'::jsonb,
  name_kana       text NULL CHECK (name_kana IS NULL OR char_length(name_kana) <= 100),
  -- SMS に入れる短い店名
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

-- お知らせ。期限が必ずある（古いお知らせが残り続けないように）
CREATE TABLE IF NOT EXISTS restaurant_news (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id   uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  owner_store_id  uuid NOT NULL,
  title           text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 60),
  body            text NULL CHECK (body IS NULL OR char_length(body) <= 1000),
  image_path      text NULL,
  translations    jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- 店ページのほかに、予約ページにも出すか
  shows_on_booking boolean NOT NULL DEFAULT true,
  starts_at       timestamptz NOT NULL DEFAULT now(),
  ends_at         timestamptz NOT NULL,
  is_published    boolean NOT NULL DEFAULT false,
  created_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  lock_no         integer NOT NULL DEFAULT 0,
  CONSTRAINT restaurant_news_range_check CHECK (starts_at < ends_at)
);
CREATE INDEX IF NOT EXISTS idx_restaurant_news_restaurant ON restaurant_news (restaurant_id, ends_at) WHERE is_published;
CREATE INDEX IF NOT EXISTS idx_restaurant_news_owner ON restaurant_news (owner_store_id, created_at DESC);

-- 投稿・レビューへの店からの返信。1 つの投稿・レビューに 1 つ（直すときは上書きする）
CREATE TABLE IF NOT EXISTS restaurant_replies (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id   uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  owner_store_id  uuid NOT NULL,
  dish_media_id   uuid NULL REFERENCES dish_media(id) ON DELETE CASCADE,
  dish_review_id  uuid NULL REFERENCES dish_reviews(id) ON DELETE CASCADE,
  body            text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  is_published    boolean NOT NULL DEFAULT false,
  -- 書いた人。客には店の名前だけを見せる
  written_by      uuid NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  lock_no         integer NOT NULL DEFAULT 0,
  CONSTRAINT restaurant_replies_target_check CHECK ((dish_media_id IS NULL) <> (dish_review_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_restaurant_replies_media
  ON restaurant_replies (owner_store_id, dish_media_id) WHERE dish_media_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_restaurant_replies_review
  ON restaurant_replies (owner_store_id, dish_review_id) WHERE dish_review_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_restaurant_replies_media ON restaurant_replies (dish_media_id) WHERE dish_media_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_restaurant_replies_review ON restaurant_replies (dish_review_id) WHERE dish_review_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_restaurant_replies_restaurant ON restaurant_replies (restaurant_id);

COMMENT ON TABLE restaurant_menus IS '店が登録したメニュー。画面は店舗向け、表示は一般向けの店ページ・予約ページ';
COMMENT ON TABLE restaurant_menu_item_media IS '品と dish_media（公式 SNS 動画など）のリンク。動画の実体は dish_media 側';
COMMENT ON TABLE restaurant_photos IS '店舗認証を通った店が登録した写真。ユーザー投稿の dish_media とは別';
COMMENT ON TABLE restaurant_profiles IS '店が書いた紹介・設備・支払方法。オープンデータ由来の列は restaurants / restaurant_links 側';
COMMENT ON TABLE restaurant_social_accounts IS '店の SNS の正。認証済みの店が保存したら、同じトランザクションで restaurant_links（source = owner）へ写す（一般向けのリンクはそちらを読む）';
COMMENT ON TABLE restaurant_featured_media IS '店が自分のページに並べる投稿。social_account_id があれば公式。品とのリンクは restaurant_menu_item_media';
COMMENT ON COLUMN restaurant_menu_items.allergen_status IS 'unchecked（未確認。既定）/ none（使っていないと店が確かめた）/ listed。写真からの読み取りで unchecked 以外にしない';

ALTER TABLE restaurant_menus ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_menu_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_menu_item_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_menu_item_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_social_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_featured_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_news ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_replies ENABLE ROW LEVEL SECURITY;
