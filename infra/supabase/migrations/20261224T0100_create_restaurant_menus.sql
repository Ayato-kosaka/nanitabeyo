-- ==============================================================================
-- 20261224T0100_create_restaurant_menus.sql
-- #2194 / #2246 / #2376 店舗が登録する品目・見出し・写真・紹介・お知らせ。
-- 登録は店舗向けの画面、表示は一般向けの店舗詳細・店舗提案・予約ページで共通
-- ==============================================================================
-- 【設計】
-- - 店舗マスターの一部なので `restaurants` と同じスキーマに置く（店舗向けだけのデータではない）。
-- - 認証前の店舗も下書きは登録できる。**公開できるのは店舗認証を通った店舗だけ**（API で判定）。同じ店舗を名乗る
--   申請は複数ありうるため、行ごとに登録元の店舗（owner_store_id）を持ち、混在を防ぐ。
--   owner_store_id は business.stores.id。店舗マスター側から店舗向けのスキーマへ依存を作らないため、
--   外部キーは張らない。
-- - 登録の単位は «品目»（メニューに載せる 1 品）とする。品目は店舗に直接属し、昼・夜・掲載の期間は品目の属性
--   （serving_slots・listed_from・listed_until）で表す。同じ品目を時間帯ごとに 2 回登録させない。
--   見出し（restaurant_menu_sections）は表示の区切りであり、公開の状態を持たない。1 件の品目に見出しは 1 つまで。
-- - 品目は «料理»（dishes。店舗 × 料理カテゴリー）に多対 1 で属する。醤油ラーメンと特製ラーメンは、同じ店舗の
--   「ラーメン」の料理を指す。写真・投稿・レビューは料理に付くため、品目の料理がそのまま店舗提案の単位になる。
-- - 品目が一般向けに表示される条件は、公開・料理の設定・掲載の期間・店舗ページの公開の 4 つ。読み取り時に
--   判定し、ほかの表へ複製しない。定期処理で状態を切り替えない。
-- - 予約で選択する «コース» は booking.courses だけに置く。品目の側に種類としてのコースを持たない。
-- - 価格は店舗が登録した表示用の値。会計の正は POS 側である。税率は payments.tax_rates から取得し、
--   «店内 / 持ち帰り / 配達» と «酒類か» で決まる（店舗に税率を選択させない）。
-- - 言語ごとの文は translations に {"en": {"name": "", "description": ""}} の形で持つ。日本語は列が正。
-- - 写真・動画は、利用者の投稿と同じ `dish_media` に置く。どの品目が写っているかは restaurant_menu_item_media に記録する。
--   1 枚の写真を 2 つの品目に使えるように、dish_media の列にはしない。
--   店舗が登録した素材かどうかは dish_media.owner_store_id で判定する（usable-dish-media-filter.ts）。
-- - 店舗の SNS は restaurant_links（source = owner）、レビューへの返信は dish_review_comments（20261231T0200）に置く。
--   店舗が追加した SNS の投稿は、専用の表を設けず、dish_media.added_by_store_id で登録元を示す。
-- - restaurant_photos は店舗の外観・内観など、任意で登録するものだけを置く。料理の写真は置かない。
--
-- 【流し方】本番では、先に 20261231T0100（dishes の索引）を流す。索引を、書き込みを止めずに作るため。
--   先に旧い形の表を作った開発環境では、このファイルは旧い表を変えない。20261231T1200 が新しい形に改める。
-- ==============================================================================

-- 品目から、同じ店舗マスターの料理だけを指すための索引。本番では 20261231T0100 が作成済みのため、何も実行しない
CREATE UNIQUE INDEX IF NOT EXISTS uq_dishes_id_restaurant ON dishes (id, restaurant_id);

-- 品目の一覧を区切る見出し（«揚げ物» など）。名前は店舗の中で重複しない（取り込みは名前で照合する）
CREATE TABLE IF NOT EXISTS restaurant_menu_sections (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id  uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  owner_store_id uuid NOT NULL,
  name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  translations   jsonb NOT NULL DEFAULT '{}'::jsonb,
  sort_order     integer NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_restaurant_menu_sections_name UNIQUE (owner_store_id, name),
  -- 品目が、同じ店舗の見出しだけを指すための参照先
  CONSTRAINT uq_restaurant_menu_sections_id_owner UNIQUE (id, owner_store_id)
);

CREATE TABLE IF NOT EXISTS restaurant_menu_items (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id    uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  owner_store_id   uuid NOT NULL,
  -- NULL は «見出しなし»。見出しを削除しても品目は残す
  section_id       uuid NULL,
  -- 店舗の料理（dishes）。未設定のまま持てるのは、非公開の品目だけ（取り込んだ品目のため NULL を許す）
  dish_id          uuid NULL,
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  description      text NULL CHECK (description IS NULL OR char_length(description) <= 1000),
  -- 最小通貨単位（円なら円）。時価・応相談は NULL にして price_note で言う。
  -- price_amount は店内の値段。持ち帰り・配達は、扱わないなら NULL
  price_amount     bigint NULL CHECK (price_amount IS NULL OR price_amount >= 0),
  -- 昼の店内価格。NULL は price_amount と同じ
  lunch_price_amount bigint NULL CHECK (lunch_price_amount IS NULL OR lunch_price_amount >= 0),
  takeout_price_amount  bigint NULL CHECK (takeout_price_amount IS NULL OR takeout_price_amount >= 0),
  delivery_price_amount bigint NULL CHECK (delivery_price_amount IS NULL OR delivery_price_amount >= 0),
  price_currency   char(3) NOT NULL DEFAULT 'JPY',
  -- すべての値段に共通。false なら、客に見せるときに税込へ直す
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
  -- 公開状態。公開には dish_id が必要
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
  -- «本日売り切れ»。この日（店舗の営業日）の間だけ売り切れとし、翌日は自動で解除される。
  -- 昼と夜の両方を止める場合は、両方に同じ日付を入れる
  lunch_sold_out_on  date NULL,
  dinner_sold_out_on date NULL,
  sort_order       integer NOT NULL DEFAULT 0,
  -- 削除の取り消しのため、日時だけを記録する。取り消せる期間が過ぎた行は削除する
  deleted_at       timestamptz NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  lock_no          integer NOT NULL DEFAULT 0,
  CONSTRAINT restaurant_menu_items_deleted_check CHECK (deleted_at IS NULL OR NOT is_published),
  CONSTRAINT restaurant_menu_items_listed_range_check CHECK (listed_from IS NULL OR listed_until IS NULL OR listed_from <= listed_until),
  -- 同じ時間帯は 2 回入れられない（{lunch,lunch} は «昼だけ» と «昼と夜» のどちらにも読めるため）
  CONSTRAINT restaurant_menu_items_serving_slots_check CHECK (serving_slots <@ ARRAY['lunch', 'dinner']
    AND cardinality(serving_slots) = ('lunch' = ANY (serving_slots))::int + ('dinner' = ANY (serving_slots))::int),
  CONSTRAINT restaurant_menu_items_publish_check CHECK (NOT is_published OR dish_id IS NOT NULL),
  -- 昼の価格だけがある状態を作らない（夜が «時価» か «入力漏れ» かを区別できないため）
  CONSTRAINT restaurant_menu_items_lunch_price_check CHECK (lunch_price_amount IS NULL OR price_amount IS NOT NULL),
  CONSTRAINT restaurant_menu_items_allergen_check CHECK (
    (allergen_status = 'listed') = (cardinality(allergens) + cardinality(may_contain) > 0)
    AND (allergen_status = 'unchecked') = (allergen_checked_at IS NULL)),
  CONSTRAINT restaurant_menu_items_serve_check CHECK (
    (serve_from_minute IS NULL) = (serve_until_minute IS NULL) AND (serve_from_minute IS NULL OR serve_from_minute < serve_until_minute)),
  -- ほかの店舗の見出しと、ほかの店舗マスターの料理は指定できない。品目が使う料理の削除は、DB が拒否する
  CONSTRAINT restaurant_menu_items_section_fk FOREIGN KEY (section_id, owner_store_id)
    REFERENCES restaurant_menu_sections (id, owner_store_id) ON DELETE SET NULL (section_id),
  CONSTRAINT restaurant_menu_items_dish_fk FOREIGN KEY (dish_id, restaurant_id) REFERENCES dishes (id, restaurant_id)
);

-- 大きさ（並・大）と、追加（のせる・替える）
CREATE TABLE IF NOT EXISTS restaurant_menu_item_options (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  menu_item_id       uuid NOT NULL REFERENCES restaurant_menu_items(id) ON DELETE CASCADE,
  -- size: どれか 1 つ / addition: いくつでも
  kind               text NOT NULL CHECK (kind IN ('size', 'addition')),
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  -- 品の値段との差。小盛りは負になる。税の扱いは品と同じ
  price_delta_amount bigint NOT NULL DEFAULT 0,
  -- 昼だけ・夜だけの場合に入れる。NULL は両方
  serving_slot       text NULL CHECK (serving_slot IS NULL OR serving_slot IN ('lunch', 'dinner')),
  translations       jsonb NOT NULL DEFAULT '{}'::jsonb,
  sort_order         integer NOT NULL DEFAULT 0,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_restaurant_menu_item_options_item ON restaurant_menu_item_options (menu_item_id, kind, sort_order);

-- 写真・動画・投稿に、どの品目が写っているか。使うのは、品目と写真の dish_id が一致する行だけとし、読み取り時に判定する。
-- 一致しない行は、品目の料理を変えた後に残ったもの。料理を元に戻すと再び使えるため、消さない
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

-- 旧い形の表がある開発環境では、列がまだ無い。その場合は、20261231T1200 が表を改めた後に、同じ索引と説明を付ける
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'restaurant_menu_items'::regclass AND attname = 'dish_id' AND NOT attisdropped) THEN
    RAISE NOTICE 'メニューの表が旧い形である。続けて 20261231T1200 まで適用する';
    RETURN;
  END IF;
  CREATE INDEX IF NOT EXISTS idx_restaurant_menu_sections_owner ON restaurant_menu_sections (owner_store_id, sort_order);
  -- 一般向けの店舗詳細
  CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_restaurant ON restaurant_menu_items (restaurant_id) WHERE is_published;
  CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_owner ON restaurant_menu_items (owner_store_id, section_id, sort_order);
  CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_section ON restaurant_menu_items (section_id) WHERE section_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_restaurant_menu_items_dish ON restaurant_menu_items (dish_id) WHERE dish_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_restaurant_menu_item_media_media ON restaurant_menu_item_media (dish_media_id);
  -- 動画のファイルは 1 品に 1 本
  CREATE UNIQUE INDEX IF NOT EXISTS uq_restaurant_menu_item_media_video ON restaurant_menu_item_media (menu_item_id) WHERE kind = 'video';
  -- 投稿者が選択できる品目は、1 つの投稿につき 1 つ
  CREATE UNIQUE INDEX IF NOT EXISTS uq_restaurant_menu_item_media_author ON restaurant_menu_item_media (dish_media_id) WHERE kind = 'author_post';
  COMMENT ON COLUMN restaurant_menu_items.dish_id IS '店舗の料理（dishes）。複数の品目が同じ料理を指してよい。公開に必須';
  COMMENT ON COLUMN restaurant_menu_items.lunch_price_amount IS '昼の店内価格。NULL は「price_amount と同じ」だけを意味する。昼だけ、または夜だけ価格が無い（時価など）場合は、昼と夜を別の品目に分ける。持ち帰り・配達の価格には影響しない';
END $$;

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
  -- 昼または夜のメニューの全体を止める。品目の設定は変えないため、戻すと元の表示になる
  paused_slots    text[] NOT NULL DEFAULT '{}',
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
  CONSTRAINT restaurant_profiles_paused_slots_check CHECK (paused_slots <@ ARRAY['lunch', 'dinner']
    AND cardinality(paused_slots) = ('lunch' = ANY (paused_slots))::int + ('dinner' = ANY (paused_slots))::int),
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

COMMENT ON TABLE restaurant_menu_items IS '店舗のメニューに載せる 1 品。登録と一般向けの表示の単位。公開・掲載の期間・提供の時間帯を品目ごとに持つ';
COMMENT ON TABLE restaurant_menu_sections IS '品目の一覧を区切る見出し。店舗に属する';
COMMENT ON TABLE restaurant_menu_item_media IS '写真・動画・投稿に、どの品目が写っているか。写真の実体は dish_media だけに置く。品目と写真の dish_id が一致する行だけを使う（一致しない行は、料理カテゴリーの変更で休止中のもの）';
COMMENT ON TABLE restaurant_photos IS '店舗が任意で登録する外観・内観などの写真。料理の写真は dish_media（owner_store_id あり）に置く';
COMMENT ON TABLE restaurant_profiles IS '店が書いた紹介・設備・支払方法。オープンデータ由来の列は restaurants / restaurant_links 側';
COMMENT ON COLUMN restaurant_menu_items.allergen_status IS 'unchecked（未確認。既定）/ none（使っていないと店が確かめた）/ listed。写真からの読み取りで unchecked 以外にしない';

ALTER TABLE restaurant_menu_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_menu_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_menu_item_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_menu_item_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_photos ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE restaurant_news ENABLE ROW LEVEL SECURITY;

-- ==============================================================================
-- dish_media に、店舗が登録した写真・動画と、店舗が追加した SNS の投稿の登録元を追加する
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

-- 店舗が追加した SNS の投稿の登録元。owner_store_id（店舗が保存した写真・動画）とは別の列にする。
-- owner_store_id に入れると、«掲載中の品目に付いた店舗の写真だけを表示する» 条件で、投稿が表示されなくなるため
ALTER TABLE dish_media ADD COLUMN IF NOT EXISTS added_by_store_id uuid NULL;
ALTER TABLE dish_media DROP CONSTRAINT IF EXISTS dish_media_added_by_store_check;
ALTER TABLE dish_media ADD CONSTRAINT dish_media_added_by_store_check
  CHECK (added_by_store_id IS NULL OR (user_id IS NULL AND owner_store_id IS NULL AND render_type = 'external_embed')) NOT VALID;
ALTER TABLE dish_media VALIDATE CONSTRAINT dish_media_added_by_store_check;
CREATE INDEX IF NOT EXISTS idx_dish_media_added_by_store ON dish_media (added_by_store_id) WHERE added_by_store_id IS NOT NULL;
COMMENT ON COLUMN dish_media.added_by_store_id IS '店舗が追加した SNS の投稿の登録元（business.stores.id）。その店舗のページが公開中の間だけ一覧に表示する。並び順には使わない。「店舗が追加」の表示と、店舗による削除・運営による停止の範囲の判定に使う';
