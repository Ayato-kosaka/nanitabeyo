-- ==============================================================================
-- #2194 お金の記録（予約の決済・返金・店の受取口座・利用料の計算と請求）
--
-- 【設計】
-- - 予約のお金は店の口座へ直接入る。当社の口座を通さない（payments.accounts が店側の口座）。
-- - 決済会社から届く通知（webhook）の受け口は 1 つ。予約の決済・利用料・広告費を同じ表で扱う。
-- - 決済会社を呼ぶ前に «やること» を operations に残す。途中で落ちても同じ鍵でやり直せる。
-- - 金額は最小通貨単位の整数。料金・割引・手数料率はコードに書かず行で持つ。
-- - カード番号・本人確認書類は持たない。決済会社の ID だけを持つ。
-- - RLS は有効・ポリシー無し（API からだけ触る）。
-- ==============================================================================
CREATE SCHEMA IF NOT EXISTS payments;

-- 届いた通知そのもの。id（決済会社の event id）で 1 回だけ処理する。本文は 90 日で消す
CREATE TABLE IF NOT EXISTS payments.provider_events (
  id            text PRIMARY KEY,
  provider      text NOT NULL DEFAULT 'stripe' CHECK (provider IN ('stripe', 'mock')),
  type          text NOT NULL,
  account_id    text NULL,
  is_live       boolean NOT NULL DEFAULT false,
  payload       jsonb NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz NULL,
  attempts      integer NOT NULL DEFAULT 0,
  last_error    text NULL
);
CREATE INDEX IF NOT EXISTS idx_payments_provider_events_pending ON payments.provider_events (received_at) WHERE processed_at IS NULL;

-- 店側の受取口座。事業者に 1 つ作り、支店で共有する（登録を店の数だけ繰り返させない）
CREATE TABLE IF NOT EXISTS payments.accounts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     uuid NOT NULL REFERENCES business.organizations(id) ON DELETE RESTRICT,
  provider            text NOT NULL DEFAULT 'stripe' CHECK (provider IN ('stripe', 'mock')),
  provider_account_id text NOT NULL,
  is_live             boolean NOT NULL DEFAULT false,
  onboarding_status   text NOT NULL DEFAULT 'pending'
    CHECK (onboarding_status IN ('pending', 'in_review', 'active', 'restricted', 'disconnected')),
  can_charge          boolean NOT NULL DEFAULT false,
  can_payout          boolean NOT NULL DEFAULT false,
  -- 足りない項目の名前だけ。入力された中身は持たない
  requirements        jsonb NOT NULL DEFAULT '[]'::jsonb,
  requirements_due_at timestamptz NULL,
  payout_schedule     text NULL CHECK (payout_schedule IS NULL OR payout_schedule IN ('manual', 'weekly', 'monthly')),
  synced_at           timestamptz NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  lock_no             integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_accounts_provider ON payments.accounts (provider, provider_account_id);
CREATE INDEX IF NOT EXISTS idx_payments_accounts_org ON payments.accounts (organization_id);

-- 店がいま使っている口座。口座が変わっても過去の決済は payments.account_id で元の口座を指す
CREATE TABLE IF NOT EXISTS payments.store_accounts (
  store_id    uuid PRIMARY KEY REFERENCES business.stores(id) ON DELETE RESTRICT,
  account_id  uuid NOT NULL REFERENCES payments.accounts(id) ON DELETE RESTRICT,
  linked_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payments_store_accounts_account ON payments.store_accounts (account_id);

-- 店の «事前決済・デポジット・カードの預かり・キャンセル料» の規則。
-- 公開した版は書き換えず新しい行を足す（予約した客には、そのときの版が当たる）
CREATE TABLE IF NOT EXISTS payments.reservation_policies (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id            uuid NOT NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  -- 同じ規則の版をまとめる鍵
  policy_key          uuid NOT NULL DEFAULT gen_random_uuid(),
  version             integer NOT NULL DEFAULT 1,
  name                text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  kind                text NOT NULL CHECK (kind IN ('none', 'card_guarantee', 'deposit', 'prepay')),
  -- 当てはめる条件（人数・コース・曜日・時間帯・入口）。空ならすべて
  conditions          jsonb NOT NULL DEFAULT '{}'::jsonb,
  amount_minor        bigint NULL CHECK (amount_minor IS NULL OR amount_minor >= 0),
  amount_per          text NOT NULL DEFAULT 'person' CHECK (amount_per IN ('person', 'party')),
  -- [{"unit": "day", "before": 1, "rate_bp": 3000, "minute": 1080}, {"unit": "hour", "before": 24, "rate_bp": 5000}]
  -- minute は «その日の何分から»（day だけ。省けば営業日の始まりから）
  cancel_tiers        jsonb NOT NULL DEFAULT '[]'::jsonb,
  no_show_rate_bp     integer NOT NULL DEFAULT 0 CHECK (no_show_rate_bp BETWEEN 0 AND 10000),
  -- 席だけの予約で、率をかける元になる平均の客単価と、その根拠の説明
  average_spend_minor bigint NULL CHECK (average_spend_minor IS NULL OR average_spend_minor >= 0),
  basis_note          text NULL CHECK (basis_note IS NULL OR char_length(basis_note) <= 500),
  -- 無断のとき自動で請求するまでの時間。NULL は人が押すまで請求しない
  auto_charge_after_hours integer NULL CHECK (auto_charge_after_hours IS NULL OR auto_charge_after_hours BETWEEN 1 AND 336),
  priority            integer NOT NULL DEFAULT 0,
  is_active           boolean NOT NULL DEFAULT true,
  published_at        timestamptz NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_payments_reservation_policies_version UNIQUE (policy_key, version)
);
CREATE INDEX IF NOT EXISTS idx_payments_reservation_policies_store ON payments.reservation_policies (store_id, priority) WHERE is_active;

-- 1 回のお金の動き。何のためのお金かは purpose と ref_id で表す
CREATE TABLE IF NOT EXISTS payments.payments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id            uuid NOT NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  purpose             text NOT NULL CHECK (purpose IN ('card_guarantee', 'reservation_prepay', 'reservation_deposit', 'cancellation_fee', 'invoice', 'ad_campaign')),
  ref_id              uuid NOT NULL,
  -- どの口座に立てたか。返金・確定・不審請求はこの口座でしか呼べない。NULL は当社の口座（利用料・広告費）
  account_id          uuid NULL REFERENCES payments.accounts(id) ON DELETE RESTRICT,
  -- キャンセル料の行から、カードを預かった元の行へ
  parent_payment_id   uuid NULL REFERENCES payments.payments(id) ON DELETE RESTRICT,
  policy_id           uuid NULL REFERENCES payments.reservation_policies(id) ON DELETE RESTRICT,
  provider            text NOT NULL DEFAULT 'stripe' CHECK (provider IN ('stripe', 'mock')),
  is_live             boolean NOT NULL DEFAULT false,
  provider_payment_id text NULL,
  provider_setup_id   text NULL,
  provider_customer_id text NULL,
  provider_payment_method_id text NULL,
  card_brand          text NULL,
  card_last4          text NULL CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$'),
  status              text NOT NULL CHECK (status IN (
                        'pending', 'requires_action', 'processing', 'card_saved', 'authorized',
                        'succeeded', 'released', 'failed', 'cancelled')),
  amount_minor        bigint NOT NULL CHECK (amount_minor >= 0),
  captured_minor      bigint NOT NULL DEFAULT 0 CHECK (captured_minor >= 0),
  refunded_minor      bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
  provider_fee_minor  bigint NULL,
  currency            char(3) NOT NULL DEFAULT 'JPY',
  -- 与信の期限。これより前に確定しないと枠が消える
  capture_before      timestamptz NULL,
  -- 客が同意した規則の写し（版・率・見せた文・言語・日時）。規則を後で変えても当時の規則で計算する
  terms_snapshot      jsonb NOT NULL DEFAULT '{}'::jsonb,
  agreed_at           timestamptz NULL,
  failure_code        text NULL,
  -- 自動で取れなかったとき、客が自分で払うページ（/pay/<トークン>）。トークンはハッシュだけを持つ
  link_token_hash     text NULL UNIQUE,
  link_expires_at     timestamptz NULL,
  idempotency_key     text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  lock_no             integer NOT NULL DEFAULT 0,
  CONSTRAINT payments_payments_capture_check CHECK (captured_minor <= amount_minor),
  CONSTRAINT payments_payments_refund_check CHECK (refunded_minor <= captured_minor),
  CONSTRAINT payments_payments_link_check CHECK (link_token_hash IS NULL OR link_expires_at IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_payments_provider ON payments.payments (provider, provider_payment_id) WHERE provider_payment_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_payments_idempotency ON payments.payments (store_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_payments_payments_ref ON payments.payments (purpose, ref_id);
CREATE INDEX IF NOT EXISTS idx_payments_payments_store ON payments.payments (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_payments_payments_capture ON payments.payments (capture_before) WHERE status = 'authorized';
-- 同じ予約にキャンセル料を 2 回取らない。決済会社の冪等キーは時間で消えるので、最後の砦は DB に置く
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_one_live_fee ON payments.payments (ref_id)
  WHERE purpose = 'cancellation_fee' AND status IN ('pending', 'requires_action', 'processing', 'succeeded');

-- 決済会社へ頼むこと。呼ぶ前に 1 行残し、結果で進める
CREATE TABLE IF NOT EXISTS payments.operations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id      uuid NOT NULL REFERENCES payments.payments(id) ON DELETE RESTRICT,
  kind            text NOT NULL CHECK (kind IN ('create_intent', 'capture', 'cancel', 'charge_fee', 'refund', 'detach_card')),
  idempotency_key text NOT NULL UNIQUE,
  amount_minor    bigint NULL,
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'done', 'failed')),
  -- NULL は自動
  requested_by    uuid NULL,
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error      text NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payments_operations_due ON payments.operations (next_attempt_at) WHERE status IN ('queued', 'sent');

CREATE TABLE IF NOT EXISTS payments.refunds (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id         uuid NOT NULL REFERENCES payments.payments(id) ON DELETE RESTRICT,
  provider_refund_id text NULL,
  amount_minor       bigint NOT NULL CHECK (amount_minor > 0),
  status             text NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  -- external: 店が決済会社の画面で直接返金した分
  reason             text NOT NULL CHECK (reason IN (
                       'guest_cancelled', 'store_cancelled', 'waived', 'duplicate', 'adjustment',
                       'party_reduced', 'seat_unavailable', 'network_rejected', 'external')),
  requested_by       uuid NULL,
  idempotency_key    text NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_refunds_provider ON payments.refunds (provider_refund_id) WHERE provider_refund_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_refunds_idempotency ON payments.refunds (payment_id, idempotency_key);

CREATE TABLE IF NOT EXISTS payments.disputes (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id          uuid NOT NULL REFERENCES payments.payments(id) ON DELETE RESTRICT,
  provider_dispute_id text NOT NULL UNIQUE,
  amount_minor        bigint NOT NULL,
  status              text NOT NULL,
  reason              text NULL,
  evidence_due_at     timestamptz NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payments_disputes_payment ON payments.disputes (payment_id);

-- ------------------------------------------------------------------------------
-- 店が払う利用料。計算は自分の DB が正で、決済会社は請求書の発行と引き落としだけに使う
-- ------------------------------------------------------------------------------
-- 料金の版。変更は新しい行を足す。契約中の店は契約時の版のまま
CREATE TABLE IF NOT EXISTS payments.plan_versions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_code       text NOT NULL,
  version         integer NOT NULL,
  name            text NOT NULL,
  is_public       boolean NOT NULL DEFAULT false,
  currency        char(3) NOT NULL DEFAULT 'JPY',
  -- 3 つの JSON の形は shared/domain/billing.ts の planFromRow が正。形の違う版は計算の前に断られる。
  -- 毎月の行 [{"item": "ledger", "name": "...", "amount_minor": 0, "is_optional": false, "is_protected": false,
  --            "tax_category": "standard"}]。is_protected の行はどの割引でも引かない
  recurring_items jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- 従量の単価 [{"item": "...", "name": "...", "unit_milli": 0, "tax_category": "standard"}]
  usage_rates     jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- 割引 [{"rule": "...", "name": "...", "applies_to": "ledger", "amount_minor": 0, "params": {"kind": ...}}]
  --   条件を満たした月: {"kind": "eligibility", "grace_days": 0}
  --   来店の還元: {"kind": "visit_credit", "cap_bp": 0, "unlinked_cap_bp": 0, "linked_rule": "...", "requires_rule": "..."}
  discount_rules  jsonb NOT NULL DEFAULT '[]'::jsonb,
  entitlements    jsonb NOT NULL DEFAULT '{}'::jsonb,
  published_at    timestamptz NULL,
  valid_from      timestamptz NOT NULL DEFAULT now(),
  valid_until     timestamptz NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_payments_plan_versions UNIQUE (plan_code, version)
);

-- 当社へ払う側としての事業者。1 事業者 = 月 1 枚の請求書
CREATE TABLE IF NOT EXISTS payments.billing_customers (
  organization_id      uuid PRIMARY KEY REFERENCES business.organizations(id) ON DELETE RESTRICT,
  provider             text NOT NULL DEFAULT 'stripe' CHECK (provider IN ('stripe', 'mock')),
  provider_customer_id text NULL UNIQUE,
  payment_method       text NOT NULL DEFAULT 'card' CHECK (payment_method IN ('card', 'bank_transfer')),
  card_brand           text NULL,
  card_last4           text NULL CHECK (card_last4 IS NULL OR card_last4 ~ '^[0-9]{4}$'),
  billing_name         text NULL,
  billing_email        extensions.citext NULL,
  -- 請求書の写しを送る先（経理・税理士など）
  billing_cc_emails    text[] NOT NULL DEFAULT '{}' CHECK (cardinality(billing_cc_emails) <= 5),
  updated_at           timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS payments.subscriptions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES business.organizations(id) ON DELETE RESTRICT,
  store_id        uuid NOT NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  plan_version_id uuid NOT NULL REFERENCES payments.plan_versions(id) ON DELETE RESTRICT,
  status          text NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'cancelled')),
  -- 有効にした追加の行（例: サイト連携）。プランの recurring_items の item
  enabled_items   text[] NOT NULL DEFAULT '{}',
  trial_ends_at   timestamptz NULL,
  started_at      timestamptz NOT NULL DEFAULT now(),
  cancel_at       timestamptz NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  lock_no         integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_subscriptions_live ON payments.subscriptions (store_id) WHERE status <> 'cancelled';
CREATE INDEX IF NOT EXISTS idx_payments_subscriptions_org ON payments.subscriptions (organization_id);

-- 店ごとの個別の条件。理由と期限が無いと登録できない
CREATE TABLE IF NOT EXISTS payments.price_agreements (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id       uuid NOT NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  applies_to     text NOT NULL,
  amount_minor   bigint NOT NULL,
  label          text NOT NULL,
  reason         text NOT NULL CHECK (char_length(reason) >= 1),
  effective_from date NOT NULL,
  effective_to   date NOT NULL,
  approved_by    uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payments_price_agreements_range_check CHECK (effective_from < effective_to)
);
CREATE INDEX IF NOT EXISTS idx_payments_price_agreements_store ON payments.price_agreements (store_id, effective_from);

-- 割引の条件を満たしているかの、毎日の判定。人が裁量で決めない
CREATE TABLE IF NOT EXISTS payments.eligibility_snapshots (
  store_id    uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  date        date NOT NULL,
  rule        text NOT NULL,
  is_met      boolean NOT NULL,
  -- 当社や連携先の障害で満たせなかった日は数えない
  is_excused  boolean NOT NULL DEFAULT false,
  -- 何があと何件足りないか
  detail      jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (store_id, date, rule)
);

-- 使った量。source_key で同じ 1 件を 2 回数えない
CREATE TABLE IF NOT EXISTS payments.usage_records (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id     uuid NOT NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  item         text NOT NULL,
  quantity     bigint NOT NULL DEFAULT 1,
  occurred_at  timestamptz NOT NULL,
  source_key   text NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_payments_usage_records_store ON payments.usage_records (store_id, item, occurred_at);

-- 利用料から引く分の台帳（クーポンの還元・調整）。追記だけ。直すときは逆の行を足す
CREATE TABLE IF NOT EXISTS payments.credit_ledger (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  store_id         uuid NOT NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  period_start     date NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('visit_credit', 'adjustment', 'reversal')),
  amount_minor     bigint NOT NULL,
  source_id        uuid NULL,
  idempotency_key  text NOT NULL UNIQUE,
  created_by       uuid NULL,
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payments_credit_ledger_store ON payments.credit_ledger (store_id, period_start);

-- 消費税率。コードに «標準・軽減» の 2 つを固定で書かず、いつから効くかつきの行で持つ
-- （飲食料品は 2027-04-01 から 2 年間 1%。店内飲食は 10% のまま）。
-- 出典: 国税庁「飲食料品に係る 2 年間の消費税率引下げについて」令和 8 年 12 月
CREATE TABLE IF NOT EXISTS payments.tax_rates (
  country     char(2) NOT NULL,
  category    text NOT NULL CHECK (category IN ('standard', 'food')),
  valid_from  date NOT NULL,
  rate_bp     integer NOT NULL CHECK (rate_bp BETWEEN 0 AND 10000),
  PRIMARY KEY (country, category, valid_from)
);
INSERT INTO payments.tax_rates (country, category, valid_from, rate_bp) VALUES
  ('JP', 'standard', '2019-10-01', 1000),
  ('JP', 'food',     '2019-10-01', 800),
  ('JP', 'food',     '2027-04-01', 100),
  ('JP', 'food',     '2029-04-01', 800)
ON CONFLICT (country, category, valid_from) DO UPDATE SET rate_bp = EXCLUDED.rate_bp;

CREATE TABLE IF NOT EXISTS payments.invoices (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     uuid NOT NULL REFERENCES business.organizations(id) ON DELETE RESTRICT,
  period_start        date NOT NULL,
  period_end          date NOT NULL,
  status              text NOT NULL CHECK (status IN ('draft', 'open', 'paid', 'void', 'uncollectible')),
  currency            char(3) NOT NULL DEFAULT 'JPY',
  subtotal_minor      bigint NOT NULL DEFAULT 0,
  -- 税の端数処理は請求書ごと・税率ごとに 1 回だけ
  tax_minor           bigint NOT NULL DEFAULT 0,
  total_minor         bigint NOT NULL DEFAULT 0,
  provider_invoice_id text NULL UNIQUE,
  finalized_at        timestamptz NULL,
  paid_at             timestamptz NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_payments_invoices_period UNIQUE (organization_id, period_start),
  CONSTRAINT payments_invoices_period_check CHECK (period_start < period_end),
  CONSTRAINT payments_invoices_total_check CHECK (total_minor = subtotal_minor + tax_minor AND subtotal_minor >= 0)
);
-- 明細。割引は負の行で見せる（引く先の行と同じ item で、rule に規則の名前が入る）
CREATE TABLE IF NOT EXISTS payments.invoice_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invoice_id      uuid NOT NULL REFERENCES payments.invoices(id) ON DELETE CASCADE,
  store_id        uuid NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  subscription_id uuid NULL REFERENCES payments.subscriptions(id) ON DELETE RESTRICT,
  item            text NOT NULL,
  -- 割引・調整の行なら、その規則（discount_rules の rule / agreement / adjustment）。毎月の行と使った分は NULL
  rule            text NULL,
  name            text NOT NULL,
  quantity        bigint NOT NULL DEFAULT 1,
  unit_milli      bigint NULL,
  amount_minor    bigint NOT NULL,
  tax_rate_bp     integer NOT NULL DEFAULT 1000 CHECK (tax_rate_bp BETWEEN 0 AND 10000),
  sort_order      integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_payments_invoice_lines_invoice ON payments.invoice_lines (invoice_id, sort_order);

COMMENT ON SCHEMA payments IS '決済・返金・受取口座・利用料。API からだけ触る（RLS 有効・ポリシー無し）';
COMMENT ON TABLE payments.payments IS '1 回のお金の動き。画面の戻り先では確定させず、決済会社に聞き直すか通知で進める';
COMMENT ON COLUMN payments.payments.terms_snapshot IS '客が同意した時点の規則の写し。キャンセル料の計算と、不審請求への反論に使う';
COMMENT ON TABLE payments.plan_versions IS '料金の版。変更は新しい行を足し、公開した行は書き換えない';
COMMENT ON TABLE payments.credit_ledger IS '追記だけ。更新・削除をしない';

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'payments' LOOP
    EXECUTE format('ALTER TABLE payments.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END $$;
REVOKE ALL ON SCHEMA payments FROM PUBLIC;
GRANT USAGE ON SCHEMA payments TO app_api_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA payments TO app_api_rw;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA payments TO app_api_rw;
-- 追記だけの表。直すときは打ち消しの行を足す
REVOKE UPDATE, DELETE ON payments.credit_ledger FROM app_api_rw;
