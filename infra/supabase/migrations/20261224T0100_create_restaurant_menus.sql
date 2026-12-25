-- ==============================================================================
-- 20261224T0100_create_restaurant_menus.sql
-- #2194 / #2246 店舗が登録する料理・見出し・写真・紹介・公式 SNS・お知らせ・返信。
-- 登録は店舗向けの画面、表示は一般向けの店舗詳細・店舗提案・予約ページで共通
-- ==============================================================================
-- 【設計】
-- - 店舗マスターの一部なので `restaurants` と同じスキーマに置く（店舗向けだけのデータではない）。
-- - 認証前の店舗も下書きは登録できる。**公開できるのは店舗認証を通った店舗だけ**（API で判定）。同じ店舗を名乗る
--   申請は複数ありうるため、行ごとに登録元の店舗（owner_store_id）を持ち、混在を防ぐ。
--   owner_store_id は business.stores.id。店舗マスター側から店舗向けのスキーマへ依存を作らないため、
--   外部キーは張らない。
-- - **登録の単位は «料理» だけとする**（#2246）。料理は店舗に直接属し、ランチ・ディナー・期間限定は料理の属性
--   （serving_slots・listed_from・listed_until）で表す。同じ料理を時間帯ごとに 2 回登録させない。
--   見出し（restaurant_menu_sections）は表示の区切りであり、公開の状態を持たない。
-- - 料理が一般向けに表示される条件は、公開・料理の種類の設定・掲載期間・店舗ページの公開の 4 つ。読み取り時に
--   判定し、ほかの表へ複製しない（store-photos.ts の LISTED_MENU_ITEM）。定期処理で状態を切り替えない。
-- - 予約で選択する «コース» は booking.courses だけに置く。料理の側に種類としてのコースを持たない。
-- - 価格は店舗が登録した表示用の値。会計の正は POS 側である。税率は payments.tax_rates から取得し、
--   «店内 / 持ち帰り / 配達» と «酒類か» で決まる（店舗に税率を選択させない）。
-- - 言語ごとの文は translations に {"en": {"name": "", "description": ""}} の形で持つ。日本語は列が正。
-- - 料理の写真・動画は、利用者の投稿と同じ `dish_media` に置き、restaurant_menu_item_media で料理と対応させる。
--   料理の種類から dishes（店舗 × 料理の種類）が決まり、店舗提案にそのまま表示される。
--   店舗が登録した素材かどうかは dish_media.owner_store_id で判定する（usable-dish-media-filter.ts）。
-- - 投稿と料理の関連付けも同じ表で、既にある `dish_media` を指す（実体を二重に持たない）。投稿者または店舗が
--   料理を選択した場合だけ行を作り、名称や種類の一致では作らない。
-- - restaurant_photos は店舗の外観・内観など、任意で登録するものだけを置く。料理の写真は置かない。
-- ==============================================================================

-- ==============================================================================
-- この表を先に作った環境（開発）だけで動作する: 料理をメニューの下に置いていた旧構造を取り除く
-- ==============================================================================
-- 旧構造（restaurant_menus）がある環境でだけ、料理に関する 5 つの表を削除して下の定義で作り直す。料理は見本データで
-- 登録し直す（scripts/dev-environment/seed.sh）。旧構造が無い環境（本番を含む）では何もしない
DO $$
BEGIN
  IF to_regclass('restaurant_menus') IS NOT NULL THEN
    DROP TABLE IF EXISTS restaurant_menu_item_media;
    DROP TABLE IF EXISTS restaurant_menu_item_options;
    -- booking.courses からの参照だけが外れる。末尾で戻す
    DROP TABLE IF EXISTS restaurant_menu_items CASCADE;
    DROP TABLE IF EXISTS restaurant_menu_sections;
    DROP TABLE IF EXISTS restaurant_menus;
  END IF;
END $$;

-- 料理の一覧を区切る見出し（«揚げ物» など）。名前は店舗の中で重複しない（取り込みは名前で照合する）
CREATE TABLE IF NOT EXISTS restaurant_menu_sections (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id  uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  owner_store_id uuid NOT NULL,
  name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  translations   jsonb NOT NULL DEFAULT '{}'::jsonb,
  sort_order     integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_restaurant_menu_sections_name UNIQUE (owner_store_id, name)
);
CREATE INDEX IF NOT EXISTS idx_restaurant_menu_sections_owner ON restaurant_menu_sections (owner_store_id, sort_order);

CREATE TABLE IF NOT EXISTS restaurant_menu_items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id    uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  owner_store_id   uuid NOT NULL,
  -- NULL は «見出しなし»。見出しを削除しても料理は残す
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
  -- 空の一覧だけでは «使用していない» と «未確認» を区別できず、健康被害につながる。
  -- 店舗が確認するまで unchecked のままとし、お客様には店舗への確認を案内する
  allergen_status  text NOT NULL DEFAULT 'unchecked' CHECK (allergen_status IN ('unchecked', 'none', 'listed')),
  allergens        text[] NOT NULL DEFAULT '{}',
  -- 使用していないが、同じ厨房で扱っている
  may_contain      text[] NOT NULL DEFAULT '{}',
  allergen_checked_at timestamptz NULL,
  labels           text[] NOT NULL DEFAULT '{}',
  is_signature     boolean NOT NULL DEFAULT false,
  -- 公開状態。公開には料理の種類が必要（API が拒否し、読み取り時にも判定する）
  is_published     boolean NOT NULL DEFAULT false,
  -- 掲載期間（店舗の営業日で判定）。NULL は開始日・終了日の指定なし
  listed_from      date NULL,
  listed_until     date NULL,
  -- 提供の時間帯。空は終日、両方を選択した場合は 2 つを入れる
  serving_slots    text[] NOT NULL DEFAULT '{}',
  -- 提供の時間帯を時刻で指定する場合だけ入れる（0:00 からの分。翌日にまたぐ場合は 1440 を超える）
  serve_from_minute  integer NULL CHECK (serve_from_minute IS NULL OR serve_from_minute BETWEEN 0 AND 2160),
  serve_until_minute integer NULL CHECK (serve_until_minute IS NULL OR serve_until_minute BETWEEN 0 AND 2160),
  translations     jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- 店舗が戻すまで売り切れ
  is_available     boolean NOT NULL DEFAULT true,
  -- «本日売り切れ»。この日（店舗の営業日）の間だけ売り切れとし、翌日は自動で解除される
  sold_out_on      date NULL,
  -- 料理の種類。店舗提案での検索と、投稿との関連付けの条件に使う。未設定のまま持てるのは非公開の料理だけ
  -- （取り込んだ料理と、種類の統廃合のため NULL を許す）
  dish_category_id text NULL REFERENCES dish_categories(id) ON DELETE SET NULL,
  sort_order       integer NOT NULL DEFAULT 0,
  -- 削除の取り消しのため、日時だけを記録する。取り消せる期間が過ぎた行は削除する
  deleted_at       timestamptz NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  lock_no          integer NOT NULL DEFAULT 0,
  CONSTRAINT restaurant_menu_items_deleted_check CHECK (deleted_at IS NULL OR NOT is_published),
  CONSTRAINT restaurant_menu_items_listed_range_check CHECK (listed_from IS NULL OR listed_until IS NULL OR listed_from <= listed_until),
  CONSTRAINT restaurant_menu_items_serving_slots_check CHECK (serving_slots <@ ARRAY['lunch', 'dinner'] AND cardinality(serving_slots) <= 2),
  CONSTRAINT restaurant_menu_items_allergen_check CHECK (
    (allergen_status = 'listed') = (cardinality(allergens) + cardinality(may_contain) > 0)
    AND (allergen_status = 'unchecked') = (allergen_checked_at IS NULL)),
  CONSTRAINT restaurant_menu_items_serve_check CHECK (
    (serve_from_minute IS NULL) = (serve_until_minute IS NULL) AND (serve_from_minute IS NULL OR serve_from_minute < serve_until_minute))
);
-- 一般向けの店舗詳細
CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_restaurant ON restaurant_menu_items (restaurant_id) WHERE is_published;
CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_owner ON restaurant_menu_items (owner_store_id, section_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_section ON restaurant_menu_items (section_id) WHERE section_id IS NOT NULL;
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

-- 料理と dish_media の対応。店舗が登録した写真・動画と、関連付けた投稿
CREATE TABLE IF NOT EXISTS restaurant_menu_item_media (
  menu_item_id   uuid NOT NULL REFERENCES restaurant_menu_items(id) ON DELETE CASCADE,
  dish_media_id  uuid NOT NULL REFERENCES dish_media(id) ON DELETE CASCADE,
  -- photo・video: 店舗が登録した写真・動画 / store_post: 店舗が関連付けた投稿 / author_post: 投稿者が関連付けた投稿。
  -- 店舗が取り消せる関連付けは store_post だけ（投稿者の選択を店舗が変更しない）
  kind           text NOT NULL CHECK (kind IN ('photo', 'video', 'store_post', 'author_post')),
  -- 店舗が登録した素材の表示順。0 が先頭
  sort_order     integer NOT NULL DEFAULT 0,
  -- 操作者（auth uid）と日時
  linked_by      uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (menu_item_id, dish_media_id)
);
CREATE INDEX IF NOT EXISTS idx_restaurant_menu_item_media_media ON restaurant_menu_item_media (dish_media_id);
-- 動画のファイルは 1 品に 1 本
CREATE UNIQUE INDEX IF NOT EXISTS uq_restaurant_menu_item_media_video ON restaurant_menu_item_media (menu_item_id) WHERE kind = 'video';
-- 投稿者が選択できる料理は 1 つの投稿につき 1 品
CREATE UNIQUE INDEX IF NOT EXISTS uq_restaurant_menu_item_media_author ON restaurant_menu_item_media (dish_media_id) WHERE kind = 'author_post';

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

-- 店舗の外観・内観など。登録は任意。料理の写真は dish_media に置く
CREATE TABLE IF NOT EXISTS restaurant_photos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id  uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  owner_store_id uuid NOT NULL,
  kind           text NOT NULL DEFAULT 'interior' CHECK (kind IN ('cover', 'exterior', 'interior', 'staff', 'other')),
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

COMMENT ON TABLE restaurant_menu_items IS '店舗が登録した料理。登録と一般向けの表示の単位。公開・掲載期間・提供の時間帯を料理ごとに持つ';
COMMENT ON TABLE restaurant_menu_sections IS '料理の一覧を区切る見出し。店舗に属する';
COMMENT ON TABLE restaurant_menu_item_media IS '料理と dish_media の対応。店舗が登録した写真・動画と、投稿者または店舗が関連付けた投稿';
COMMENT ON TABLE restaurant_photos IS '店舗が任意で登録する外観・内観などの写真。料理の写真は dish_media（owner_store_id あり）に置く';
COMMENT ON TABLE restaurant_profiles IS '店が書いた紹介・設備・支払方法。オープンデータ由来の列は restaurants / restaurant_links 側';
COMMENT ON TABLE restaurant_social_accounts IS '店の SNS の正。認証済みの店が保存したら、同じトランザクションで restaurant_links（source = owner）へ写す（一般向けのリンクはそちらを読む）';
COMMENT ON TABLE restaurant_featured_media IS '店が自分のページに並べる投稿。social_account_id があれば公式。料理との関連付けは restaurant_menu_item_media';
COMMENT ON COLUMN restaurant_menu_items.allergen_status IS 'unchecked（未確認。既定）/ none（使っていないと店が確かめた）/ listed。写真からの読み取りで unchecked 以外にしない';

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

-- ==============================================================================
-- dish_media に、店舗が登録した写真・動画の登録元を追加する
-- ==============================================================================
-- user_id（投稿した利用者）とは別の列にする。店舗自身の素材を利用者の投稿と区別して表示するためと、
-- 担当者の退会で素材が削除されないようにするため。business.stores への外部キーを張らない理由は冒頭と同じ
ALTER TABLE dish_media ADD COLUMN IF NOT EXISTS owner_store_id uuid NULL;
ALTER TABLE dish_media DROP CONSTRAINT IF EXISTS dish_media_owner_check;
ALTER TABLE dish_media ADD CONSTRAINT dish_media_owner_check
  CHECK (user_id IS NULL OR owner_store_id IS NULL) NOT VALID;
ALTER TABLE dish_media VALIDATE CONSTRAINT dish_media_owner_check;
CREATE INDEX IF NOT EXISTS idx_dish_media_owner_store ON dish_media (owner_store_id) WHERE owner_store_id IS NOT NULL;
COMMENT ON COLUMN dish_media.owner_store_id IS '店舗が登録した写真・動画の登録元（business.stores.id）。NULL は利用者の投稿・SNS・Google の取り込み。user_id と両方は入らない';

-- ==============================================================================
-- この表を先に作った環境（開発）を、上の定義にそろえる
-- ==============================================================================
-- 料理・メニュー表の写真は、行と画像を残したまま «その他»・非公開にする
ALTER TABLE restaurant_photos DROP CONSTRAINT IF EXISTS restaurant_photos_kind_check;
UPDATE restaurant_photos SET kind = 'other', is_published = false WHERE kind IN ('food', 'menu');
ALTER TABLE restaurant_photos ADD CONSTRAINT restaurant_photos_kind_check
  CHECK (kind IN ('cover', 'exterior', 'interior', 'staff', 'other')) NOT VALID;
ALTER TABLE restaurant_photos VALIDATE CONSTRAINT restaurant_photos_kind_check;

-- 旧構造の削除で外れた、コースから料理への参照を戻す（booking.courses を先に作った環境だけ）
DO $$
BEGIN
  IF to_regclass('booking.courses') IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = to_regclass('booking.courses') AND contype = 'f' AND confrelid = to_regclass('restaurant_menu_items')
  ) THEN
    UPDATE booking.courses c SET menu_item_id = NULL
    WHERE c.menu_item_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM restaurant_menu_items i WHERE i.id = c.menu_item_id);
    ALTER TABLE booking.courses ADD CONSTRAINT courses_menu_item_id_fkey
      FOREIGN KEY (menu_item_id) REFERENCES restaurant_menu_items(id) ON DELETE SET NULL;
  END IF;
END $$;
