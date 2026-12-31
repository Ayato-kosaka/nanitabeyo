-- ==============================================================================
-- #2194 投稿の募集（広告）・PR 表示・成果・報酬・クーポン
--
-- 【設計】
-- - 売るのは «投稿の募集» で、表示の順位ではない。**おすすめ・検索の SQL からこのスキーマを読まない。**
-- - 配分率・上限・待つ日数は rule_versions の行で持つ。過去の募集は作成時の版で計算する。
-- - 報酬の台帳は追記だけ。残高は合計で出す。
-- - PR 表示（disclosures）は募集が終わっても消さない。
-- - RLS は有効・ポリシー無し（API からだけ触る）。
-- ==============================================================================
CREATE SCHEMA IF NOT EXISTS ads;

CREATE TABLE IF NOT EXISTS ads.rule_versions (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  version                integer NOT NULL UNIQUE,
  platform_rate_bp       integer NOT NULL CHECK (platform_rate_bp BETWEEN 0 AND 10000),
  creator_rate_bp        integer NOT NULL CHECK (creator_rate_bp BETWEEN 0 AND 10000),
  -- 原資に足して店へ請求する割合。原資からは引かない
  surcharge_bp           integer NOT NULL DEFAULT 0 CHECK (surcharge_bp BETWEEN 0 AND 10000),
  -- 成果の種類ごとの重み {"map_open": 1, "reservation": 5, "visit": 10}
  weights                jsonb NOT NULL DEFAULT '{}'::jsonb,
  cap_per_outcome_minor  bigint NULL CHECK (cap_per_outcome_minor IS NULL OR cap_per_outcome_minor >= 0),
  cap_per_creator_bp     integer NULL CHECK (cap_per_creator_bp IS NULL OR cap_per_creator_bp BETWEEN 0 AND 10000),
  min_budget_minor       bigint NOT NULL DEFAULT 0 CHECK (min_budget_minor >= 0),
  attribution_days       integer NOT NULL DEFAULT 30 CHECK (attribution_days BETWEEN 1 AND 365),
  hold_days              integer NOT NULL DEFAULT 30 CHECK (hold_days BETWEEN 0 AND 365),
  min_payout_minor       bigint NOT NULL DEFAULT 0 CHECK (min_payout_minor >= 0),
  valid_from             timestamptz NOT NULL DEFAULT now(),
  created_at             timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ads_rule_versions_rate_check CHECK (platform_rate_bp + creator_rate_bp = 10000)
);

CREATE TABLE IF NOT EXISTS ads.campaigns (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id         uuid NOT NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  restaurant_id    uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  rule_version_id  uuid NOT NULL REFERENCES ads.rule_versions(id) ON DELETE RESTRICT,
  title            text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 60),
  message          text NULL CHECK (message IS NULL OR char_length(message) <= 500),
  -- 特に撮ってほしい料理（menu item）。空なら店の料理すべて
  focus_menu_item_ids uuid[] NOT NULL DEFAULT '{}',
  status           text NOT NULL DEFAULT 'draft' CHECK (status IN (
                     'draft', 'in_review', 'rejected', 'awaiting_payment', 'scheduled', 'active',
                     'paused', 'ended', 'settling', 'settled', 'canceled')),
  -- 投稿者に配る元になる額（原資）と、店が払う額（原資 + 上乗せ）
  budget_minor     bigint NOT NULL CHECK (budget_minor > 0),
  charge_minor     bigint NOT NULL,
  currency         char(3) NOT NULL DEFAULT 'JPY',
  starts_at        timestamptz NOT NULL,
  ends_at          timestamptz NOT NULL,
  review_note      text NULL,
  reviewed_by      uuid NULL,
  reviewed_at      timestamptz NULL,
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  lock_no          integer NOT NULL DEFAULT 0,
  CONSTRAINT ads_campaigns_range_check CHECK (starts_at < ends_at),
  CONSTRAINT ads_campaigns_charge_check CHECK (charge_minor >= budget_minor),
  -- 同じ店の募集は期間を重ねない（どちらの募集の成果か決まらなくなる）
  CONSTRAINT ex_ads_campaigns_overlap EXCLUDE USING gist (store_id WITH =, tstzrange(starts_at, ends_at, '[)') WITH &&)
    WHERE (status IN ('awaiting_payment', 'scheduled', 'active', 'paused', 'ended', 'settling', 'settled'))
);
CREATE INDEX IF NOT EXISTS idx_ads_campaigns_store ON ads.campaigns (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ads_campaigns_active ON ads.campaigns (restaurant_id, ends_at) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS ads.campaign_posts (
  campaign_id      uuid NOT NULL REFERENCES ads.campaigns(id) ON DELETE CASCADE,
  dish_media_id    uuid NOT NULL REFERENCES dish_media(id) ON DELETE CASCADE,
  creator_user_id  uuid NOT NULL,
  is_opted_out     boolean NOT NULL DEFAULT false,
  notified_at      timestamptz NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_id, dish_media_id)
);
CREATE INDEX IF NOT EXISTS idx_ads_campaign_posts_media ON ads.campaign_posts (dish_media_id);

-- 投稿に出す «PR» の根拠。募集が終わっても表示は残す
CREATE TABLE IF NOT EXISTS ads.disclosures (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dish_media_id          uuid NOT NULL REFERENCES dish_media(id) ON DELETE CASCADE,
  reason                 text NOT NULL CHECK (reason IN ('campaign', 'self_declared', 'operator')),
  sponsor_restaurant_id  uuid NULL REFERENCES restaurants(id) ON DELETE SET NULL,
  campaign_id            uuid NULL REFERENCES ads.campaigns(id) ON DELETE SET NULL,
  basis                  jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at             timestamptz NOT NULL DEFAULT now(),
  revoked_at             timestamptz NULL,
  revoked_by             uuid NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_ads_disclosures_live ON ads.disclosures (dish_media_id, reason) WHERE revoked_at IS NULL;

-- 投稿や店のページを見たあとに起きたこと（ページ・地図・電話・サイト・予約・来店）。サーバーだけが書く
CREATE TABLE IF NOT EXISTS ads.outcome_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            text NOT NULL CHECK (kind IN ('page_view', 'map_open', 'phone_call', 'site_open', 'reservation', 'visit')),
  restaurant_id   uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  dish_media_id   uuid NULL REFERENCES dish_media(id) ON DELETE SET NULL,
  reservation_id  uuid NULL REFERENCES booking.reservations(id) ON DELETE SET NULL,
  actor_user_id   uuid NULL,
  source          text NOT NULL,
  -- 同じ人の同じ日の同じ操作を 1 回に数えるための鍵
  dedupe_key      text NOT NULL UNIQUE,
  occurred_at     timestamptz NOT NULL DEFAULT now(),
  -- 本人・店の関係者・取り消しなどで数えないとき、その理由
  invalid_reason  text NULL
);
CREATE INDEX IF NOT EXISTS idx_ads_outcome_events_restaurant ON ads.outcome_events (restaurant_id, occurred_at DESC);
CREATE INDEX IF NOT EXISTS idx_ads_outcome_events_media ON ads.outcome_events (dish_media_id, occurred_at DESC);

-- 店の分析画面に出す日ごとの集計（投稿ごと）。生データから作り直せる
CREATE TABLE IF NOT EXISTS ads.daily_metrics (
  restaurant_id  uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  dish_media_id  uuid NOT NULL REFERENCES dish_media(id) ON DELETE CASCADE,
  date           date NOT NULL,
  impressions    integer NOT NULL DEFAULT 0,
  viewers        integer NOT NULL DEFAULT 0,
  completes      integer NOT NULL DEFAULT 0,
  saves          integer NOT NULL DEFAULT 0,
  page_views     integer NOT NULL DEFAULT 0,
  map_opens      integer NOT NULL DEFAULT 0,
  phone_calls    integer NOT NULL DEFAULT 0,
  site_opens     integer NOT NULL DEFAULT 0,
  reservations   integer NOT NULL DEFAULT 0,
  visits         integer NOT NULL DEFAULT 0,
  -- 集計した日の料理カテゴリー。店舗が品目の料理を変えても、過去の実績の料理名を変えないため
  dish_category_id text NULL REFERENCES dish_categories(id) ON DELETE SET NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, date, dish_media_id)
);

-- 同じ集計の、店ぜんぶの分。投稿ごとの合計では出せない «重複を除いた人数» と、投稿を経ずに起きたことを持つ。
-- その日の行があれば集計済み。数が 0 の日と、まだ集計していない日を区別する
CREATE TABLE IF NOT EXISTS ads.daily_store_metrics (
  restaurant_id  uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  date           date NOT NULL,
  impressions    integer NOT NULL DEFAULT 0,
  viewers        integer NOT NULL DEFAULT 0,
  completes      integer NOT NULL DEFAULT 0,
  saves          integer NOT NULL DEFAULT 0,
  page_views     integer NOT NULL DEFAULT 0,
  map_opens      integer NOT NULL DEFAULT 0,
  phone_calls    integer NOT NULL DEFAULT 0,
  site_opens     integer NOT NULL DEFAULT 0,
  reservations   integer NOT NULL DEFAULT 0,
  visits         integer NOT NULL DEFAULT 0,
  -- 0 時台から 23 時台までの表示の数
  hourly_impressions integer[] NOT NULL DEFAULT array_fill(0, ARRAY[24]) CHECK (cardinality(hourly_impressions) = 24),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (restaurant_id, date)
);

CREATE TABLE IF NOT EXISTS ads.settlements (
  campaign_id        uuid PRIMARY KEY REFERENCES ads.campaigns(id) ON DELETE RESTRICT,
  pool_minor         bigint NOT NULL CHECK (pool_minor >= 0),
  distributed_minor  bigint NOT NULL CHECK (distributed_minor >= 0),
  refund_minor       bigint NOT NULL CHECK (refund_minor >= 0),
  -- 計算の入力と結果の写し。確定した後は変えない
  snapshot           jsonb NOT NULL,
  confirmed_by       uuid NULL,
  confirmed_at       timestamptz NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ads_settlements_sum_check CHECK (distributed_minor <= pool_minor)
);

-- 投稿者の報酬の台帳。追記だけ。amount_minor は符号つき
CREATE TABLE IF NOT EXISTS ads.reward_ledger (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  creator_user_id  uuid NOT NULL,
  campaign_id      uuid NULL REFERENCES ads.campaigns(id) ON DELETE RESTRICT,
  dish_media_id    uuid NULL REFERENCES dish_media(id) ON DELETE SET NULL,
  kind             text NOT NULL CHECK (kind IN ('accrued', 'confirmed', 'reversed', 'withheld_tax', 'paid', 'adjustment')),
  amount_minor     bigint NOT NULL,
  currency         char(3) NOT NULL DEFAULT 'JPY',
  available_at     timestamptz NULL,
  idempotency_key  text NOT NULL UNIQUE,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ads_reward_ledger_creator ON ads.reward_ledger (creator_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS ads.creator_accounts (
  user_id              uuid PRIMARY KEY,
  is_adult_confirmed   boolean NOT NULL DEFAULT false,
  resident_country     char(2) NULL,
  payout_method        text NOT NULL DEFAULT 'bank_transfer' CHECK (payout_method IN ('bank_transfer', 'connect')),
  provider_account_id  text NULL UNIQUE,
  -- 振込先。アプリ側で暗号化した値だけを入れる（平文を入れない）
  payout_details_encrypted bytea NULL,
  status               text NOT NULL DEFAULT 'incomplete' CHECK (status IN ('incomplete', 'active', 'suspended')),
  invoice_registration_number text NULL CHECK (invoice_registration_number IS NULL OR invoice_registration_number ~ '^T[0-9]{13}$'),
  terms_version        text NULL,
  terms_agreed_at      timestamptz NULL,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS ads.payout_batches (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  period_start  date NOT NULL UNIQUE,
  status        text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'processing', 'done', 'failed')),
  approved_by   uuid NULL,
  approved_at   timestamptz NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS ads.payout_items (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id              uuid NOT NULL REFERENCES ads.payout_batches(id) ON DELETE RESTRICT,
  creator_user_id       uuid NOT NULL,
  gross_minor           bigint NOT NULL CHECK (gross_minor >= 0),
  fee_minor             bigint NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  withheld_tax_minor    bigint NOT NULL DEFAULT 0 CHECK (withheld_tax_minor >= 0),
  net_minor             bigint NOT NULL,
  provider_transfer_id  text NULL UNIQUE,
  status                text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid', 'failed')),
  idempotency_key       text NOT NULL UNIQUE,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_ads_payout_items UNIQUE (batch_id, creator_user_id),
  CONSTRAINT ads_payout_items_net_check CHECK (net_minor = gross_minor - fee_minor - withheld_tax_minor AND net_minor >= 0)
);

-- ------------------------------------------------------------------------------
-- 店のおごり・割引（クーポン）
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ads.coupons (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id          uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  title             text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 60),
  -- 1 枚に 1 種類だけ。«品物か割引か» を客に選ばせると、割引のほうも景品として扱われる
  benefit_kind      text NOT NULL CHECK (benefit_kind IN ('item', 'amount_off', 'percent_off')),
  -- item: その品のふだんの値段 / amount_off: 引く額
  benefit_minor     bigint NULL CHECK (benefit_minor IS NULL OR benefit_minor > 0),
  percent_bp        integer NULL CHECK (percent_bp IS NULL OR percent_bp BETWEEN 1 AND 10000),
  currency          char(3) NOT NULL DEFAULT 'JPY',
  min_spend_minor   bigint NOT NULL DEFAULT 0 CHECK (min_spend_minor >= 0),
  per_party_limit   integer NOT NULL DEFAULT 1 CHECK (per_party_limit BETWEEN 1 AND 20),
  audience          text NOT NULL DEFAULT 'all' CHECK (audience IN ('all', 'first_visit')),
  -- 同じ人が、次に使えるまでの日数。0 は毎回使える。店が決める
  reuse_days        integer NOT NULL DEFAULT 0 CHECK (reuse_days BETWEEN 0 AND 3650),
  valid_from        date NOT NULL,
  valid_until       date NOT NULL,
  is_active         boolean NOT NULL DEFAULT true,
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  lock_no           integer NOT NULL DEFAULT 0,
  CONSTRAINT ads_coupons_range_check CHECK (valid_from <= valid_until),
  CONSTRAINT ads_coupons_benefit_check CHECK ((benefit_kind = 'percent_off') = (percent_bp IS NOT NULL)
    AND (benefit_kind = 'percent_off') = (benefit_minor IS NULL)),
  -- 品物をつけるときの上限（景品の規制）。最低の会計額が 1,000 円未満なら 200 円、以上ならその 20% まで
  CONSTRAINT ads_coupons_premium_limit_check CHECK (benefit_kind <> 'item' OR currency <> 'JPY'
    OR benefit_minor * per_party_limit <= GREATEST(200, CASE WHEN min_spend_minor >= 1000 THEN min_spend_minor / 5 ELSE 200 END))
);
CREATE INDEX IF NOT EXISTS idx_ads_coupons_store ON ads.coupons (store_id, valid_until) WHERE is_active;

-- 会員が毎月使える枚数
CREATE TABLE IF NOT EXISTS ads.guest_passes (
  user_id       uuid NOT NULL,
  period_start  date NOT NULL,
  granted       integer NOT NULL CHECK (granted >= 0),
  used          integer NOT NULL DEFAULT 0 CHECK (used >= 0),
  PRIMARY KEY (user_id, period_start),
  CONSTRAINT ads_guest_passes_used_check CHECK (used <= granted)
);

CREATE TABLE IF NOT EXISTS ads.coupon_redemptions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  coupon_id       uuid NOT NULL REFERENCES ads.coupons(id) ON DELETE RESTRICT,
  store_id        uuid NOT NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  -- 予約 1 件に 1 枚
  reservation_id  uuid NOT NULL UNIQUE REFERENCES booking.reservations(id) ON DELETE RESTRICT,
  -- 会員登録をせずに予約した客は NULL。同じ人かどうかは予約の電話番号でも確かめる
  user_id         uuid NULL,
  status          text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'visited', 'settled', 'credited', 'rejected', 'released')),
  verified_by     text NULL CHECK (verified_by IS NULL OR verified_by IN ('pos', 'qr', 'staff')),
  -- 利用の有無を確かめたメンバーかスタッフ
  checked_by      uuid NULL,
  bill_minor      bigint NULL CHECK (bill_minor IS NULL OR bill_minor >= 0),
  reject_reason   text NULL,
  visited_at      timestamptz NULL,
  settled_at      timestamptz NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ads_coupon_redemptions_store ON ads.coupon_redemptions (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ads_coupon_redemptions_user ON ads.coupon_redemptions (user_id, store_id, created_at DESC);

COMMENT ON SCHEMA ads IS '投稿の募集・PR 表示・成果・報酬・クーポン。おすすめと検索の並びはこのスキーマを読まない';
COMMENT ON TABLE ads.reward_ledger IS '追記だけ。更新・削除をしない';
COMMENT ON TABLE ads.disclosures IS '募集が終わっても PR の表示を残すため、行を消さない';

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'ads' LOOP
    EXECUTE format('ALTER TABLE ads.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END $$;
REVOKE ALL ON SCHEMA ads FROM PUBLIC;
GRANT USAGE ON SCHEMA ads TO app_api_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ads TO app_api_rw;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ads TO app_api_rw;
-- 追記だけの表。直すときは打ち消しの行を足す
REVOKE UPDATE, DELETE ON ads.reward_ledger FROM app_api_rw;
