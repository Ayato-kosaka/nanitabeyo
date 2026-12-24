-- ==============================================================================
-- 20261224T0000_create_business_schema.sql
-- #2194 / #2197 店舗向け（予約台帳）の土台: 事業者・店舗・スタッフ・権限・店舗認証・監査
-- ==============================================================================
-- 【設計】
-- - 店舗向けの業務データは `public`（一般向けの既存テーブル）と分け、業務ドメイン別の
--   スキーマに置く（2026-12-24 決定）。ここは «誰が・どの店を・何の権限で» を持つ `business`。
-- - **店舗マスターは増やさない。** 店名・住所・位置の正は既存の `restaurants` 1 か所で、
--   `business.stores` は «この店を業務で使っている契約単位» である。店名を複製しない。
-- - 参照先の `restaurants` はスキーマ修飾しない（apply-migration.sh の search_path で解決する）。
-- - 全テーブル RLS 有効・ポリシー無し。読み書きは API（service role）経由だけ。
-- - 値域は PG の enum ではなく CHECK で持つ（値を足すときに後方互換で広げられる）。
-- ==============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto" WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "btree_gist" WITH SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS "citext" WITH SCHEMA extensions;

-- API が使う権限のまとまり（ログイン不可）。実際に接続するロールは DCL でここへ入れる。
-- 端末（anon / authenticated）にはどの業務スキーマも見せない
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_api_rw') THEN
    CREATE ROLE app_api_rw NOLOGIN;
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS business;

-- ------------------------------------------------------------------------------
-- 事業者（会社・個人事業主）。契約・請求・系列店の単位
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS business.organizations (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  kind             text NOT NULL DEFAULT 'corporation' CHECK (kind IN ('corporation', 'sole_proprietor')),
  contact_email    extensions.citext NULL,
  contact_phone    text NULL,
  -- 適格請求書発行事業者の登録番号（T + 13 桁）。無い事業者もいる
  invoice_registration_number text NULL CHECK (invoice_registration_number IS NULL OR invoice_registration_number ~ '^T[0-9]{13}$'),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  -- 全員に二段階認証を求めるか（本部の方針）
  require_mfa      boolean NOT NULL DEFAULT false,
  -- 最後の来店からこの月数が過ぎた客は、氏名と連絡先を消す（件数などの集計は残す）。NULL は消さない
  guest_retention_months integer NULL DEFAULT 36 CHECK (guest_retention_months IS NULL OR guest_retention_months BETWEEN 1 AND 120),
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  lock_no          integer NOT NULL DEFAULT 0
);

-- ------------------------------------------------------------------------------
-- 店舗。全業務テーブルの仕切り（テナント）は store_id で切る
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS business.stores (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id     uuid NOT NULL REFERENCES business.organizations(id) ON DELETE RESTRICT,
  -- 店舗マスター。店名・住所・位置はここから読む。
  -- 練習用の店と、店舗マスターに無い店の申請中は NULL（架空の店を一般向けの検索や地図に出さないため、
  -- マスターに仮の行を作らない）。認証済みになるには必ず要る
  restaurant_id       uuid NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  -- 社内での呼び名。restaurant_id が無い間は、これが店名になる
  display_name        text NULL CHECK (display_name IS NULL OR char_length(display_name) BETWEEN 1 AND 100),
  -- 認証前に入れた営業時間。認証できたら restaurant_opening_hours（source = 'store'）へ写して NULL に戻す。
  -- 認証前の値を直接マスターへ書くと、他人が本物の店の営業時間を変えられる
  draft_opening_hours jsonb NULL,
  timezone            text NOT NULL DEFAULT 'Asia/Tokyo',
  phone               text NULL,
  verification_status text NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('unverified', 'pending', 'verified', 'rejected')),
  verified_at         timestamptz NULL,
  -- 予約ページの URL の末尾（/r/<slug>）。未設定なら restaurant_id で開く
  slug                extensions.citext NULL CHECK (slug IS NULL OR slug ~ '^[a-z0-9][a-z0-9-]{2,49}$'),
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'closed')),
  -- 練習用の店。客へのメール・SMS・決済・外部連携を実際には動かさない
  is_demo             boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  lock_no             integer NOT NULL DEFAULT 0,
  CONSTRAINT business_stores_name_check CHECK (restaurant_id IS NOT NULL OR display_name IS NOT NULL),
  CONSTRAINT business_stores_verified_check
    CHECK (verification_status <> 'verified' OR (restaurant_id IS NOT NULL AND NOT is_demo))
);
CREATE INDEX IF NOT EXISTS idx_business_stores_org ON business.stores (organization_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_stores_slug ON business.stores (slug) WHERE slug IS NOT NULL;
-- 同じ店を «認証済み» で持てるのは 1 事業者だけ。未認証の申請は複数ありうる（なりすましを含む）ので、
-- 全行の一意にはしない
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_stores_verified_restaurant
  ON business.stores (restaurant_id) WHERE verification_status = 'verified';
CREATE INDEX IF NOT EXISTS idx_business_stores_restaurant ON business.stores (restaurant_id);

-- 店のまとまり（地域・ブランド）。1 店が複数に入れる。権限と «系列店の空き» の単位になる
CREATE TABLE IF NOT EXISTS business.store_groups (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES business.organizations(id) ON DELETE CASCADE,
  name            text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
  -- 満席のとき、この中の他の店の空きを客と店員に案内してよいか
  shares_availability boolean NOT NULL DEFAULT false,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_store_groups_org ON business.store_groups (organization_id);
CREATE TABLE IF NOT EXISTS business.store_group_members (
  group_id  uuid NOT NULL REFERENCES business.store_groups(id) ON DELETE CASCADE,
  store_id  uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  PRIMARY KEY (group_id, store_id)
);
CREATE INDEX IF NOT EXISTS idx_business_store_group_members_store ON business.store_group_members (store_id);

-- ------------------------------------------------------------------------------
-- 店舗認証（この店の人であることの確認）
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS business.store_verifications (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id       uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  method         text NOT NULL CHECK (method IN ('phone_call', 'sms', 'postcard', 'document', 'website', 'manual')),
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  -- 確認コードは平文で持たない
  code_hash      text NULL,
  code_expires_at timestamptz NULL,
  attempts       integer NOT NULL DEFAULT 0,
  -- 営業許可証などの置き場所（非公開バケットのパス）
  document_path  text NULL,
  requested_by   uuid NOT NULL,
  reviewed_by    uuid NULL,
  reviewed_at    timestamptz NULL,
  review_note    text NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_store_verifications_store ON business.store_verifications (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_business_store_verifications_pending ON business.store_verifications (created_at) WHERE status = 'pending';

-- ------------------------------------------------------------------------------
-- 所属（ログインできる人）。ユーザー ID は一般向けと共通（auth uid）
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS business.members (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id  uuid NOT NULL REFERENCES business.organizations(id) ON DELETE CASCADE,
  user_id          uuid NOT NULL,
  display_name     text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 100),
  email            extensions.citext NULL,
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'removed')),
  last_active_at   timestamptz NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  lock_no          integer NOT NULL DEFAULT 0,
  CONSTRAINT uq_business_members_org_user UNIQUE (organization_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_business_members_user ON business.members (user_id) WHERE status = 'active';

-- 役割の割り当て。範囲は 店 / 店のまとまり / 事業者の全店（どちらも NULL。本部）の 3 つ。
-- 役割ごとに何ができるかは shared の権限表（コード）が正で、店ごとの差分だけを下の表に持つ
CREATE TABLE IF NOT EXISTS business.member_roles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id   uuid NOT NULL REFERENCES business.members(id) ON DELETE CASCADE,
  store_id    uuid NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  group_id    uuid NULL REFERENCES business.store_groups(id) ON DELETE CASCADE,
  role        text NOT NULL CHECK (role IN ('owner', 'admin', 'manager', 'staff', 'viewer')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  -- owner / admin は事業者全体の役割。店やまとまりの単位では付けない
  CONSTRAINT business_member_roles_scope_check CHECK (role NOT IN ('owner', 'admin') OR (store_id IS NULL AND group_id IS NULL)),
  CONSTRAINT business_member_roles_target_check CHECK (store_id IS NULL OR group_id IS NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_member_roles_scope
  ON business.member_roles (member_id, COALESCE(store_id, group_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS idx_business_member_roles_store ON business.member_roles (store_id);

CREATE TABLE IF NOT EXISTS business.role_permission_overrides (
  organization_id uuid NOT NULL REFERENCES business.organizations(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('manager', 'staff', 'viewer')),
  permission      text NOT NULL,
  allowed         boolean NOT NULL,
  updated_by      uuid NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, role, permission)
);

CREATE TABLE IF NOT EXISTS business.invitations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES business.organizations(id) ON DELETE CASCADE,
  store_id        uuid NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  email           extensions.citext NOT NULL,
  role            text NOT NULL CHECK (role IN ('admin', 'manager', 'staff', 'viewer')),
  token_hash      text NOT NULL UNIQUE,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  expires_at      timestamptz NOT NULL,
  invited_by      uuid NOT NULL,
  accepted_by     uuid NULL,
  accepted_at     timestamptz NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_invitations_org ON business.invitations (organization_id, status);

-- ------------------------------------------------------------------------------
-- 店のスタッフ名簿。ログインを持たない人（共用のタブレットを使うアルバイト等）も載せ、
-- «誰が受けたか・誰が直したか» を残す。PIN は共用端末での切り替え用
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS business.staff (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  member_id   uuid NULL REFERENCES business.members(id) ON DELETE SET NULL,
  name        text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  role        text NOT NULL DEFAULT 'staff' CHECK (role IN ('manager', 'staff', 'viewer')),
  pin_hash    text NULL,
  color       text NULL,
  sort_order  integer NOT NULL DEFAULT 0,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  lock_no     integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_business_staff_store ON business.staff (store_id, sort_order) WHERE is_active;

-- 店に置く共用端末。店長が 1 度登録すると、スタッフは PIN だけで使える
CREATE TABLE IF NOT EXISTS business.devices (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id       uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  name           text NOT NULL,
  token_hash     text NOT NULL UNIQUE,
  registered_by  uuid NOT NULL,
  last_seen_at   timestamptz NULL,
  app_version    text NULL,
  -- どの端末が未送信を抱えたままか。店長と運営が見る
  last_synced_seq bigint NULL,
  pending_count  integer NOT NULL DEFAULT 0 CHECK (pending_count >= 0),
  revoked_at     timestamptz NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_devices_store ON business.devices (store_id) WHERE revoked_at IS NULL;

-- 画面を閉じていても届く知らせの宛先（Web Push）。端末か、ログインした人のどちらかに付く
CREATE TABLE IF NOT EXISTS business.push_subscriptions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  device_id   uuid NULL REFERENCES business.devices(id) ON DELETE CASCADE,
  member_id   uuid NULL REFERENCES business.members(id) ON DELETE CASCADE,
  endpoint    text NOT NULL UNIQUE,
  keys        jsonb NOT NULL,
  -- 受け取る知らせの種類。空ならすべて
  kinds       text[] NOT NULL DEFAULT '{}',
  failed_at   timestamptz NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT business_push_subscriptions_owner_check CHECK (device_id IS NOT NULL OR member_id IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_business_push_subscriptions_store ON business.push_subscriptions (store_id) WHERE failed_at IS NULL;

-- ------------------------------------------------------------------------------
-- 外部のシステム（POS・店の AI など）がつなぐための鍵
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS business.api_keys (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id     uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  name         text NOT NULL,
  key_prefix   text NOT NULL,
  key_hash     text NOT NULL UNIQUE,
  scopes       text[] NOT NULL DEFAULT '{}',
  last_used_at timestamptz NULL,
  expires_at   timestamptz NULL,
  revoked_at   timestamptz NULL,
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_api_keys_store ON business.api_keys (store_id) WHERE revoked_at IS NULL;

-- ------------------------------------------------------------------------------
-- 操作の履歴（予約以外の設定・権限・請求の変更）。予約の履歴は booking.reservation_events
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS business.audit_logs (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES business.organizations(id) ON DELETE CASCADE,
  store_id        uuid NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  actor_kind      text NOT NULL CHECK (actor_kind IN ('member', 'staff', 'api_key', 'ai', 'operator', 'system')),
  actor_id        uuid NULL,
  actor_name      text NULL,
  action          text NOT NULL,
  target_type     text NOT NULL,
  target_id       text NULL,
  -- 変更前後。⚠️ 個人情報・秘密の値は入れない（項目名だけ残す）
  detail          jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_audit_logs_org ON business.audit_logs (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_business_audit_logs_store ON business.audit_logs (store_id, created_at DESC);

-- 客の情報を外へ書き出した記録。理由を必ず残し、店長以上へ知らせる
CREATE TABLE IF NOT EXISTS business.export_logs (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES business.organizations(id) ON DELETE CASCADE,
  store_id        uuid NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  member_id       uuid NULL REFERENCES business.members(id) ON DELETE SET NULL,
  kind            text NOT NULL CHECK (kind IN ('guests', 'reservations', 'analytics', 'billing', 'audit')),
  reason          text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  row_count       integer NOT NULL CHECK (row_count >= 0),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_export_logs_org ON business.export_logs (organization_id, created_at DESC);

-- ------------------------------------------------------------------------------
-- 運営（当社）側の管理者。店舗認証の審査・問い合わせ対応に使う
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS business.operators (
  user_id     uuid PRIMARY KEY,
  role        text NOT NULL CHECK (role IN ('admin', 'support')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- 機能の出し分け（例: 公開前の機能を特定の店・人だけに開ける）
CREATE TABLE IF NOT EXISTS business.feature_flags (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  flag        text NOT NULL,
  store_id    uuid NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  user_id     uuid NULL,
  enabled     boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT business_feature_flags_target_check CHECK (store_id IS NOT NULL OR user_id IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_feature_flags_target
  ON business.feature_flags (flag, COALESCE(store_id, '00000000-0000-0000-0000-000000000000'::uuid),
                             COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid));

COMMENT ON SCHEMA business IS '店舗向け: 事業者・店舗・所属・権限・店舗認証・監査。店舗マスターは restaurants が正';
COMMENT ON TABLE business.stores IS '業務で使う店の単位。店名・住所・位置は restaurants を正とし、ここへ複製しない';
COMMENT ON COLUMN business.stores.verification_status IS '店舗認証。verified の行は 1 店につき 1 つだけ（部分一意索引）';
COMMENT ON COLUMN business.members.user_id IS '一般向けと共通の auth uid。匿名ユーザーは API 側で拒否する';
COMMENT ON COLUMN business.member_roles.store_id IS 'store_id と group_id がどちらも NULL なら «その事業者の全店»';

DO $$
DECLARE t record;
BEGIN
  FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'business' LOOP
    EXECUTE format('ALTER TABLE business.%I ENABLE ROW LEVEL SECURITY', t.tablename);
  END LOOP;
END $$;
REVOKE ALL ON SCHEMA business FROM PUBLIC;
GRANT USAGE ON SCHEMA business TO app_api_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA business TO app_api_rw;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA business TO app_api_rw;
-- 追記だけの表。直すときは打ち消しの行を足す
REVOKE UPDATE, DELETE ON business.audit_logs FROM app_api_rw;
REVOKE UPDATE, DELETE ON business.export_logs FROM app_api_rw;
