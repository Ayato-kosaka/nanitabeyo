-- ==============================================================================
-- #2194 お金の記録（決済・返金・店への入金・利用料の請求）
--
-- 【設計】
-- - 予約の事前決済・デポジット・キャンセル料と、店が払う利用料・広告費を同じ表で持つ。
--   決済会社から届く通知（webhook）の受け口が 1 つなので、分けると二重処理の検査も 2 つになる。
-- - **成立の判断は webhook だけ**で行う。画面の戻り先では確定しない。
-- - 金額は最小通貨単位の整数。料金・手数料率はコードに書かず plan_versions の行で持つ。
-- - カード番号・本人確認書類は持たない。決済会社の ID だけを持つ。
-- - RLS は有効・ポリシー無し（API からだけ触る）。
-- ==============================================================================
CREATE SCHEMA IF NOT EXISTS payments;

-- 届いた通知そのもの。event_id で 1 回だけ処理する
CREATE TABLE IF NOT EXISTS payments.provider_events (
  id            text PRIMARY KEY,
  provider      text NOT NULL DEFAULT 'stripe' CHECK (provider IN ('stripe', 'mock')),
  type          text NOT NULL,
  account_id    text NULL,
  is_live       boolean NOT NULL DEFAULT false,
  payload       jsonb NOT NULL,
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz NULL,
  attempts      integer NOT NULL DEFAULT 0,
  last_error    text NULL
);
CREATE INDEX IF NOT EXISTS idx_payments_provider_events_pending ON payments.provider_events (received_at) WHERE processed_at IS NULL;

-- 店が客からのお金を受け取る口座
CREATE TABLE IF NOT EXISTS payments.store_accounts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     uuid NOT NULL REFERENCES business.organizations(id) ON DELETE RESTRICT,
  store_id            uuid NOT NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  provider            text NOT NULL DEFAULT 'stripe' CHECK (provider IN ('stripe', 'mock')),
  provider_account_id text NOT NULL,
  onboarding_status   text NOT NULL DEFAULT 'pending' CHECK (onboarding_status IN ('pending', 'restricted', 'active', 'disabled')),
  can_charge          boolean NOT NULL DEFAULT false,
  can_payout          boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  lock_no             integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_store_accounts_store ON payments.store_accounts (store_id, provider);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_store_accounts_provider ON payments.store_accounts (provider, provider_account_id);

-- 1 回のお金の動き。何のためのお金かは purpose と ref_id で表す
CREATE TABLE IF NOT EXISTS payments.payments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id            uuid NOT NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  purpose             text NOT NULL CHECK (purpose IN ('reservation_prepay', 'reservation_deposit', 'cancellation_fee', 'subscription', 'ad_campaign')),
  ref_id              uuid NOT NULL,
  provider            text NOT NULL DEFAULT 'stripe' CHECK (provider IN ('stripe', 'mock')),
  provider_payment_id text NULL,
  -- 後から請求するために預かったカード（番号ではなく決済会社の ID）
  provider_setup_id   text NULL,
  status              text NOT NULL CHECK (status IN ('pending', 'card_saved', 'authorized', 'succeeded', 'failed', 'cancelled')),
  amount_minor        bigint NOT NULL CHECK (amount_minor >= 0),
  refunded_minor      bigint NOT NULL DEFAULT 0 CHECK (refunded_minor >= 0),
  provider_fee_minor  bigint NULL,
  currency            char(3) NOT NULL DEFAULT 'JPY',
  -- 同意した規則の写し。規則を後で変えても、当時の客には当時の規則で請求する
  terms_snapshot      jsonb NOT NULL DEFAULT '{}'::jsonb,
  agreed_at           timestamptz NULL,
  failure_code        text NULL,
  idempotency_key     text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  lock_no             integer NOT NULL DEFAULT 0,
  CONSTRAINT payments_payments_refund_check CHECK (refunded_minor <= amount_minor)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_payments_provider ON payments.payments (provider, provider_payment_id) WHERE provider_payment_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_payments_idempotency ON payments.payments (store_id, idempotency_key);
CREATE INDEX IF NOT EXISTS idx_payments_payments_ref ON payments.payments (purpose, ref_id);
CREATE INDEX IF NOT EXISTS idx_payments_payments_store ON payments.payments (store_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payments.refunds (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id         uuid NOT NULL REFERENCES payments.payments(id) ON DELETE RESTRICT,
  provider_refund_id text NULL,
  amount_minor       bigint NOT NULL CHECK (amount_minor > 0),
  status             text NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed')),
  reason             text NOT NULL CHECK (reason IN ('guest_cancelled', 'store_cancelled', 'waived', 'duplicate', 'adjustment')),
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
  provider_dispute_id text NOT NULL,
  amount_minor        bigint NOT NULL,
  status              text NOT NULL,
  reason              text NULL,
  evidence_due_at     timestamptz NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_disputes_provider ON payments.disputes (provider_dispute_id);

-- 店の «事前決済・デポジット・キャンセル料» の規則
CREATE TABLE IF NOT EXISTS payments.reservation_policies (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  kind            text NOT NULL CHECK (kind IN ('none', 'card_guarantee', 'deposit', 'prepay')),
  -- 当てはめる条件（人数・コース・曜日・時間帯）。空ならすべて
  conditions      jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- 1 名あたり、または 1 組あたりの額
  amount_minor    bigint NULL CHECK (amount_minor IS NULL OR amount_minor >= 0),
  amount_per      text NOT NULL DEFAULT 'person' CHECK (amount_per IN ('person', 'party')),
  -- [{"hours_before": 24, "rate_bp": 10000}, …] 何時間前からいくら
  cancel_tiers    jsonb NOT NULL DEFAULT '[]'::jsonb,
  priority        integer NOT NULL DEFAULT 0,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  lock_no         integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_payments_reservation_policies_store ON payments.reservation_policies (store_id, priority) WHERE is_active;

-- 料金の版。変更は新しい行を足す。契約中の店は契約時の版のまま
CREATE TABLE IF NOT EXISTS payments.plan_versions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plan_code       text NOT NULL,
  version         integer NOT NULL,
  name            text NOT NULL,
  is_public       boolean NOT NULL DEFAULT false,
  base_fee_minor  bigint NOT NULL DEFAULT 0 CHECK (base_fee_minor >= 0),
  currency        char(3) NOT NULL DEFAULT 'JPY',
  -- 使える機能・含まれる量・従量・割引の条件
  entitlements    jsonb NOT NULL DEFAULT '{}'::jsonb,
  usage_rates     jsonb NOT NULL DEFAULT '{}'::jsonb,
  discount_rules  jsonb NOT NULL DEFAULT '[]'::jsonb,
  valid_from      timestamptz NOT NULL DEFAULT now(),
  valid_until     timestamptz NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_plan_versions ON payments.plan_versions (plan_code, version);

CREATE TABLE IF NOT EXISTS payments.subscriptions (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id          uuid NOT NULL REFERENCES business.organizations(id) ON DELETE RESTRICT,
  store_id                 uuid NOT NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  plan_version_id          uuid NOT NULL REFERENCES payments.plan_versions(id) ON DELETE RESTRICT,
  status                   text NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'cancelled')),
  provider_customer_id     text NULL,
  provider_subscription_id text NULL,
  trial_ends_at            timestamptz NULL,
  current_period_start     timestamptz NULL,
  current_period_end       timestamptz NULL,
  cancel_at                timestamptz NULL,
  created_at               timestamptz NOT NULL DEFAULT now(),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  lock_no                  integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_subscriptions_live ON payments.subscriptions (store_id) WHERE status <> 'cancelled';

-- 月ごとの明細。割引（条件の達成など）も 1 行として見せる
CREATE TABLE IF NOT EXISTS payments.invoices (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  subscription_id     uuid NOT NULL REFERENCES payments.subscriptions(id) ON DELETE RESTRICT,
  organization_id     uuid NOT NULL REFERENCES business.organizations(id) ON DELETE RESTRICT,
  period_start        date NOT NULL,
  period_end          date NOT NULL,
  status              text NOT NULL CHECK (status IN ('draft', 'open', 'paid', 'void', 'uncollectible')),
  subtotal_minor      bigint NOT NULL DEFAULT 0,
  discount_minor      bigint NOT NULL DEFAULT 0,
  tax_minor           bigint NOT NULL DEFAULT 0,
  total_minor         bigint NOT NULL DEFAULT 0,
  currency            char(3) NOT NULL DEFAULT 'JPY',
  lines               jsonb NOT NULL DEFAULT '[]'::jsonb,
  provider_invoice_id text NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payments_invoices_period_check CHECK (period_start < period_end),
  CONSTRAINT payments_invoices_total_check CHECK (total_minor = subtotal_minor - discount_minor + tax_minor AND total_minor >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_invoices_period ON payments.invoices (subscription_id, period_start);
CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_invoices_provider ON payments.invoices (provider_invoice_id) WHERE provider_invoice_id IS NOT NULL;

DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'payments' LOOP
    EXECUTE format('ALTER TABLE payments.%I ENABLE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

COMMENT ON SCHEMA payments IS '決済・返金・受取口座・利用料。API からだけ触る（RLS 有効・ポリシー無し）';
COMMENT ON TABLE payments.payments IS '1 回のお金の動き。成立の判断は webhook だけで行う';
COMMENT ON COLUMN payments.payments.terms_snapshot IS '客が同意した時点のキャンセル規則の写し';
COMMENT ON TABLE payments.plan_versions IS '料金の版。変更は新しい行を足し、過去の行は書き換えない';
