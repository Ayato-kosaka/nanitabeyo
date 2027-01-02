-- ==============================================================================
-- 20261224T0000_create_business_schema.sql
-- #2194 / #2197 店舗向け（予約台帳）の土台: 事業者・店舗・所属・ログイン・共用端末・鍵・通知・監査
-- ==============================================================================
-- 【設計】
-- - 店舗向けの業務データは `public`（一般向けの既存テーブル）と分け、業務ドメイン別の
--   スキーマに置く（2026-12-24 決定）。ここは «誰が・どの店を・何の権限で» を持つ `business`。
-- - **店舗マスターは増やさない。** 店名・住所・位置の正は既存の `restaurants` 1 か所で、
--   `business.stores` は «この店を業務で使っている契約単位» である。店名を複製しない。
-- - 参照先の `restaurants` はスキーマ修飾しない（apply-migration.sh の search_path で解決する）。
-- - 全テーブル RLS 有効・ポリシー無し。読み書きは API（service role）経由だけ。
-- - 値域は PG の enum ではなく CHECK で持つ（値を足すときに後方互換で広げられる）。
-- - トークン・PIN・鍵・確認コードは、どの表でもハッシュか暗号文だけを持つ。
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
  -- 契約の相手と «特定商取引法に基づく表記» に使う
  representative_name text NULL CHECK (representative_name IS NULL OR char_length(representative_name) <= 100),
  postal_code      text NULL,
  address          text NULL CHECK (address IS NULL OR char_length(address) <= 300),
  -- 適格請求書発行事業者の登録番号（T + 13 桁）。無い事業者もいる
  invoice_registration_number text NULL CHECK (invoice_registration_number IS NULL OR invoice_registration_number ~ '^T[0-9]{13}$'),
  status           text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'closed')),
  -- 全員に二段階認証を求めるか（本部の方針）
  require_mfa      boolean NOT NULL DEFAULT false,
  -- 最後の来店からこの月数が過ぎた客は、氏名と連絡先を消す（件数などの集計は残す）。NULL は消さない
  guest_retention_months integer NULL DEFAULT 36 CHECK (guest_retention_months IS NULL OR guest_retention_months BETWEEN 1 AND 120),
  -- 解約。purge_after までは見られて書き出せる。過ぎたら客の情報を消す（監査と請求の記録は残す）
  closed_at        timestamptz NULL,
  close_reason     text NULL CHECK (close_reason IS NULL OR char_length(close_reason) <= 500),
  purge_after      timestamptz NULL,
  created_by       uuid NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  lock_no          integer NOT NULL DEFAULT 0,
  CONSTRAINT business_organizations_closed_check CHECK ((status = 'closed') = (closed_at IS NOT NULL))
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
  -- 認証前に入れた営業時間と、電話・公式サイト {"phone": "", "website": ""}。認証できたら restaurant_opening_hours と
  -- restaurant_links（どちらも source = 'owner'）へ写して NULL に戻す。
  -- 認証前の値を直接マスターへ書くと、他人が本物の店の営業時間や電話番号を変えられる。
  -- 練習用の店と、マスターに無い店では、ここにある値がそのまま正になる。
  -- draft_links には、運営者でない間に登録した SNS（social）と SNS の投稿（posts）も置く
  draft_opening_hours jsonb NULL,
  draft_links         jsonb NULL,
  timezone            text NOT NULL DEFAULT 'Asia/Tokyo',
  verification_status text NOT NULL DEFAULT 'unverified'
    CHECK (verification_status IN ('unverified', 'pending', 'verified', 'rejected')),
  verified_at         timestamptz NULL,
  -- 予約ページの URL の末尾（/r/<slug>）。未設定なら restaurant_id で開く
  slug                extensions.citext NULL CHECK (slug IS NULL OR slug ~ '^[a-z0-9][a-z0-9-]{2,49}$'),
  status              text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'closed')),
  -- 休業の終わり。過ぎたら active へ戻す。NULL は店が戻すまで
  paused_until        timestamptz NULL,
  closed_at           timestamptz NULL,
  -- 練習用の店。客へのメール・SMS・決済・外部連携を実際には動かさない
  is_demo             boolean NOT NULL DEFAULT false,
  -- はじめての設定の途中経過 {"<段>": "done" | "skipped"}。閉じても、別の端末でも続きから
  setup_steps         jsonb NOT NULL DEFAULT '{}'::jsonb,
  setup_completed_at  timestamptz NULL,
  -- 店が «載っている情報に変わりはない» と確かめた時刻
  info_confirmed_at   timestamptz NULL,
  -- 共用端末: 触らないまま何分で «だれ？» に戻すか。manager_only は、店長の操作のときだけ PIN を求める
  pin_idle_minutes    integer NOT NULL DEFAULT 10 CHECK (pin_idle_minutes BETWEEN 1 AND 60),
  pin_scope           text NOT NULL DEFAULT 'every_write' CHECK (pin_scope IN ('every_write', 'manager_only')),
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  lock_no             integer NOT NULL DEFAULT 0,
  CONSTRAINT business_stores_closed_check CHECK ((status = 'closed') = (closed_at IS NOT NULL)),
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
  method         text NOT NULL CHECK (method IN
                   ('phone_call', 'sms', 'postcard', 'permit', 'document', 'website', 'gbp', 'official_sns', 'manual')),
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'expired')),
  -- 確認コードは平文で持たない
  code_hash      text NULL,
  code_expires_at timestamptz NULL,
  attempts       integer NOT NULL DEFAULT 0,
  -- 営業許可証などの置き場所（非公開バケットのパス）
  document_path  text NULL,
  -- 照合の結果だけ（番号が一致した、など）。個人情報を入れない
  evidence       jsonb NOT NULL DEFAULT '{}'::jsonb,
  requested_by   uuid NOT NULL,
  reviewed_by    uuid NULL,
  reviewed_at    timestamptz NULL,
  reject_code    text NULL,
  review_note    text NULL,
  -- 書類を消す日。審査が済んだ書類をいつまでも持たない
  purge_after    timestamptz NULL,
  purged_at      timestamptz NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_store_verifications_store ON business.store_verifications (store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_business_store_verifications_pending ON business.store_verifications (created_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_business_store_verifications_purge ON business.store_verifications (purge_after)
  WHERE document_path IS NOT NULL AND purged_at IS NULL;

-- 認証済みの店を、別の事業者が «うちの店だ» と申し出たとき
CREATE TABLE IF NOT EXISTS business.store_ownership_disputes (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id     uuid NOT NULL REFERENCES restaurants(id) ON DELETE RESTRICT,
  current_store_id  uuid NOT NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  claimant_store_id uuid NOT NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'kept', 'moved', 'withdrawn')),
  -- 今の持ち主が答える期限
  respond_by        timestamptz NOT NULL,
  decided_by        uuid NULL,
  decided_at        timestamptz NULL,
  note              text NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT business_store_ownership_disputes_pair_check CHECK (current_store_id <> claimant_store_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_store_ownership_disputes_open
  ON business.store_ownership_disputes (restaurant_id) WHERE status = 'open';

-- 運営が確かめてから効く変更。ピンを動かすと検索に出る範囲が変わり、閉店は予約と検索から外れるため、
-- 店の操作だけでは店舗マスターを書き換えない
CREATE TABLE IF NOT EXISTS business.store_change_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  -- new_restaurant: 店舗マスターに無い店を作る / transfer: 運営会社が変わる
  kind            text NOT NULL CHECK (kind IN ('name', 'location', 'closure', 'reopening', 'transfer', 'new_restaurant')),
  before          jsonb NOT NULL DEFAULT '{}'::jsonb,
  after           jsonb NOT NULL,
  -- 運営会社の変更で、店を受け取る事業者
  target_organization_id uuid NULL REFERENCES business.organizations(id) ON DELETE RESTRICT,
  reason          text NULL CHECK (reason IS NULL OR char_length(reason) <= 1000),
  -- 根拠の書類（非公開バケットのパス）
  document_paths  text[] NOT NULL DEFAULT '{}',
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  requested_by    uuid NOT NULL,
  reviewed_by     uuid NULL,
  reviewed_at     timestamptz NULL,
  reject_code     text NULL,
  review_note     text NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT business_store_change_requests_transfer_check CHECK ((kind = 'transfer') = (target_organization_id IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_store_change_requests_open
  ON business.store_change_requests (store_id, kind) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_business_store_change_requests_pending
  ON business.store_change_requests (created_at) WHERE status = 'pending';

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

-- «オーナーが 0 人» を DB で断る。確かめるのは確定の直前なので、
-- 1 つのトランザクションの中で «新しいオーナーを付けてから外す» は通る
CREATE OR REPLACE FUNCTION business.assert_active_owner() RETURNS trigger
  LANGUAGE plpgsql AS $$
DECLARE org uuid;
BEGIN
  IF TG_TABLE_NAME = 'members' THEN
    org := OLD.organization_id;
  ELSE
    SELECT organization_id INTO org FROM business.members WHERE id = OLD.member_id;
  END IF;
  -- 2 人のオーナーが同時に互いを外すのを防ぐため、事業者の行で順番に並べる
  PERFORM 1 FROM business.organizations WHERE id = org AND status <> 'closed' FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM business.member_roles r JOIN business.members m ON m.id = r.member_id
    WHERE m.organization_id = org AND m.status = 'active' AND r.role = 'owner'
  ) THEN
    RAISE EXCEPTION 'organization % has no active owner', org
      USING ERRCODE = 'check_violation', CONSTRAINT = 'business_last_owner';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS business_member_roles_last_owner ON business.member_roles;
CREATE CONSTRAINT TRIGGER business_member_roles_last_owner AFTER UPDATE OR DELETE ON business.member_roles
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.role = 'owner')
  EXECUTE FUNCTION business.assert_active_owner();
DROP TRIGGER IF EXISTS business_members_last_owner ON business.members;
CREATE CONSTRAINT TRIGGER business_members_last_owner AFTER UPDATE OF status OR DELETE ON business.members
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.status = 'active')
  EXECUTE FUNCTION business.assert_active_owner();

-- オーナーの移譲。相手が受けてから猶予を置いて成立する（乗っ取られても取り消す時間を残す）
CREATE TABLE IF NOT EXISTS business.owner_transfers (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES business.organizations(id) ON DELETE RESTRICT,
  from_member_id  uuid NOT NULL REFERENCES business.members(id) ON DELETE RESTRICT,
  to_member_id    uuid NOT NULL REFERENCES business.members(id) ON DELETE RESTRICT,
  status          text NOT NULL DEFAULT 'requested' CHECK (status IN ('requested', 'accepted', 'completed', 'cancelled', 'expired')),
  -- 渡した側に残す役割。NULL は事業者から外れる
  keep_role       text NULL CHECK (keep_role IS NULL OR keep_role IN ('owner', 'admin')),
  accepted_at     timestamptz NULL,
  effective_at    timestamptz NULL,
  completed_at    timestamptz NULL,
  expires_at      timestamptz NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT business_owner_transfers_pair_check CHECK (from_member_id <> to_member_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_owner_transfers_open
  ON business.owner_transfers (organization_id) WHERE status IN ('requested', 'accepted');

CREATE TABLE IF NOT EXISTS business.role_permission_overrides (
  organization_id uuid NOT NULL REFERENCES business.organizations(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('manager', 'staff', 'viewer')),
  permission      text NOT NULL,
  allowed         boolean NOT NULL,
  updated_by      uuid NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, role, permission)
);

-- 招待。1 通で «店ごとの役割» をまとめて渡す（何の役割かは invitation_roles）
CREATE TABLE IF NOT EXISTS business.invitations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES business.organizations(id) ON DELETE CASCADE,
  email           extensions.citext NOT NULL,
  display_name    text NOT NULL CHECK (char_length(display_name) BETWEEN 1 AND 100),
  token_hash      text NOT NULL UNIQUE,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'revoked', 'expired')),
  expires_at      timestamptz NOT NULL,
  invited_by      uuid NOT NULL,
  sent_count      integer NOT NULL DEFAULT 1 CHECK (sent_count >= 1),
  last_sent_at    timestamptz NOT NULL DEFAULT now(),
  accepted_by     uuid NULL,
  accepted_at     timestamptz NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_invitations_org ON business.invitations (organization_id, status);
-- 同じ人への有効な招待は 1 通だけ（再送はトークンを再発行する）
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_invitations_pending
  ON business.invitations (organization_id, email) WHERE status = 'pending';
-- 範囲の決まりは member_roles と同じ。owner は招待では渡せない（owner_transfers）
CREATE TABLE IF NOT EXISTS business.invitation_roles (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  invitation_id  uuid NOT NULL REFERENCES business.invitations(id) ON DELETE CASCADE,
  store_id       uuid NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  group_id       uuid NULL REFERENCES business.store_groups(id) ON DELETE CASCADE,
  role           text NOT NULL CHECK (role IN ('admin', 'manager', 'staff', 'viewer')),
  CONSTRAINT business_invitation_roles_target_check CHECK (store_id IS NULL OR group_id IS NULL),
  CONSTRAINT business_invitation_roles_scope_check CHECK (role <> 'admin' OR (store_id IS NULL AND group_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_invitation_roles_scope
  ON business.invitation_roles (invitation_id, COALESCE(store_id, group_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- ------------------------------------------------------------------------------
-- ログイン 1 回ごとの記録と、二段階の確認
-- ------------------------------------------------------------------------------
-- 認証の基盤の期限は一般向けと共通なので、店向けの期限・二段階・強制ログアウトはこの行で決める。
-- 毎回ここを見るため、停止と退職は次の 1 回目の通信から効く
CREATE TABLE IF NOT EXISTS business.member_sessions (
  -- ログインのトークンの session_id
  auth_session_id  uuid PRIMARY KEY,
  user_id          uuid NOT NULL,
  started_at       timestamptz NOT NULL DEFAULT now(),
  last_seen_at     timestamptz NOT NULL DEFAULT now(),
  second_factor_at timestamptz NULL,
  second_factor    text NULL CHECK (second_factor IS NULL OR second_factor IN ('totp', 'recovery_code', 'sso')),
  expires_at       timestamptz NOT NULL,
  revoked_at       timestamptz NULL,
  revoked_reason   text NULL,
  ip               inet NULL,
  user_agent       text NULL,
  CONSTRAINT business_member_sessions_factor_check CHECK ((second_factor_at IS NULL) = (second_factor IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_business_member_sessions_user ON business.member_sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS business.second_factors (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL,
  name           text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 50),
  -- 暗号化した秘密。鍵は DB の外に置き、どの版の鍵で包んだかだけを持つ
  secret_enc     bytea NOT NULL,
  key_version    smallint NOT NULL,
  -- 最後に通した時間の区切り。同じ 6 桁の使い回しを断る
  last_used_step bigint NULL,
  failed_count   integer NOT NULL DEFAULT 0,
  locked_until   timestamptz NULL,
  -- 1 度も通していない登録は、二段階として数えない
  verified_at    timestamptz NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_second_factors_user ON business.second_factors (user_id);

CREATE TABLE IF NOT EXISTS business.recovery_codes (
  user_id     uuid NOT NULL,
  code_hash   text NOT NULL,
  used_at     timestamptz NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, code_hash)
);

-- 会社の認証基盤でのログイン（SAML）。どの事業者のものか
CREATE TABLE IF NOT EXISTS business.sso_connections (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES business.organizations(id) ON DELETE RESTRICT,
  -- 認証の基盤の側の ID
  provider_id     uuid NOT NULL UNIQUE,
  domains         text[] NOT NULL DEFAULT '{}',
  is_required     boolean NOT NULL DEFAULT false,
  -- 相手の側の二段階を «通した» と数えるか
  trusts_idp_mfa  boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'testing' CHECK (status IN ('testing', 'active', 'disabled')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_sso_connections_org ON business.sso_connections (organization_id);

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
  -- 4〜6 桁しか無いので、DB の外の秘密と人の ID を混ぜたハッシュにする。秘密の版を必ず一緒に持つ
  pin_hash         text NULL,
  pin_key_version  smallint NULL,
  pin_updated_at   timestamptz NULL,
  -- 数えるのは照合の前に 1 文の UPDATE で行う（同時に何本投げても上限を超えて照合されない）
  pin_failed_count integer NOT NULL DEFAULT 0,
  pin_locked_until timestamptz NULL,
  color       text NULL,
  sort_order  integer NOT NULL DEFAULT 0,
  is_active   boolean NOT NULL DEFAULT true,
  -- 辞めた日。行と名前は履歴のために残す
  left_on     date NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  lock_no     integer NOT NULL DEFAULT 0,
  CONSTRAINT business_staff_pin_check CHECK ((pin_hash IS NULL) = (pin_key_version IS NULL)),
  CONSTRAINT business_staff_left_check CHECK (left_on IS NULL OR (NOT is_active AND pin_hash IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_business_staff_member ON business.staff (member_id) WHERE member_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_business_staff_store ON business.staff (store_id, sort_order) WHERE is_active;

-- 店に置く共用端末。店長が 1 度登録すると、スタッフは PIN だけで使える
CREATE TABLE IF NOT EXISTS business.devices (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id       uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  name           text NOT NULL,
  kind           text NOT NULL DEFAULT 'tablet' CHECK (kind IN ('tablet', 'pc', 'phone', 'display')),
  -- この端末でできることの上限。PIN を入れた人の役割がこれより上でも、ここまで
  max_role       text NOT NULL DEFAULT 'manager' CHECK (max_role IN ('manager', 'staff', 'viewer')),
  token_hash     text NOT NULL UNIQUE,
  -- 鍵は定期に入れ替える。旧い鍵は少しの間だけ通し、期限後に来たら複製を疑って端末を止める
  previous_token_hash  text NULL,
  previous_valid_until timestamptz NULL,
  token_rotated_at     timestamptz NOT NULL DEFAULT now(),
  failed_pin_count integer NOT NULL DEFAULT 0,
  pin_locked_until timestamptz NULL,
  registered_by  uuid NOT NULL,
  last_seen_at   timestamptz NULL,
  last_ip        inet NULL,
  app_version    text NULL,
  -- どの端末が未送信を抱えたままか。店長と運営が見る
  last_synced_seq bigint NULL,
  pending_count  integer NOT NULL DEFAULT 0 CHECK (pending_count >= 0),
  revoked_at     timestamptz NULL,
  revoked_by     uuid NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT business_devices_previous_token_check CHECK ((previous_token_hash IS NULL) = (previous_valid_until IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_business_devices_store ON business.devices (store_id) WHERE revoked_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_devices_previous_token
  ON business.devices (previous_token_hash) WHERE previous_token_hash IS NOT NULL;

-- 端末を足すための短いコード（1 回だけ）
CREATE TABLE IF NOT EXISTS business.device_pairings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  code_hash   text NOT NULL UNIQUE,
  name        text NOT NULL,
  max_role    text NOT NULL DEFAULT 'manager' CHECK (max_role IN ('manager', 'staff', 'viewer')),
  created_by  uuid NOT NULL,
  expires_at  timestamptz NOT NULL,
  device_id   uuid NULL REFERENCES business.devices(id) ON DELETE SET NULL,
  used_at     timestamptz NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- 共用端末を «いま操作している人»
CREATE TABLE IF NOT EXISTS business.staff_sessions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  device_id     uuid NOT NULL REFERENCES business.devices(id) ON DELETE CASCADE,
  staff_id      uuid NOT NULL REFERENCES business.staff(id) ON DELETE CASCADE,
  token_hash    text NOT NULL UNIQUE,
  started_at    timestamptz NOT NULL DEFAULT now(),
  last_seen_at  timestamptz NOT NULL DEFAULT now(),
  expires_at    timestamptz NOT NULL,
  ended_at      timestamptz NULL,
  end_reason    text NULL CHECK (end_reason IS NULL OR end_reason IN ('switched', 'idle', 'expired', 'revoked', 'day_closed'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_staff_sessions_active ON business.staff_sessions (device_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_business_staff_sessions_staff ON business.staff_sessions (staff_id) WHERE ended_at IS NULL;

-- 店長がその場で «この 1 回だけ» 許可した記録。操作者を店長に切り替えない
-- （店長が離れたあと、スタッフが店長のまま操作を続ける事故を防ぐ）
CREATE TABLE IF NOT EXISTS business.step_up_approvals (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id              uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  requested_by_staff_id uuid NULL REFERENCES business.staff(id) ON DELETE SET NULL,
  approver_staff_id     uuid NULL REFERENCES business.staff(id) ON DELETE SET NULL,
  approver_member_id    uuid NULL REFERENCES business.members(id) ON DELETE SET NULL,
  permission            text NOT NULL,
  target_type           text NOT NULL,
  target_id             text NOT NULL,
  -- 送り直す要求の中身。違う中身には使えない
  body_hash             text NOT NULL,
  token_hash            text NOT NULL UNIQUE,
  expires_at            timestamptz NOT NULL,
  used_at               timestamptz NULL,
  created_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_step_up_approvals_store ON business.step_up_approvals (store_id, created_at DESC);

-- ------------------------------------------------------------------------------
-- 店の人への通知（見るだけのもの）。対応が要るものは booking.inbox_items
-- ------------------------------------------------------------------------------
-- 【設計】出来事の一覧と既定の送り先は shared の定数が正で、ここには店が変えた分だけを持つ。
-- 一般向けのアプリの通知（notifications / notification_recipients）とは別物なので、名前を分ける
CREATE TABLE IF NOT EXISTS business.alert_rules (
  store_id       uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  event          text NOT NULL,
  -- 送り先の種類。空は «送らない»
  channels       text[] NOT NULL CHECK (channels <@ ARRAY['screen', 'push', 'email']),
  has_sound      boolean NOT NULL DEFAULT false,
  -- 毎朝の一覧など、決まった時刻に送るもの（0:00 からの分）
  send_at_minute integer NULL CHECK (send_at_minute IS NULL OR send_at_minute BETWEEN 0 AND 1439),
  updated_by     uuid NOT NULL,
  updated_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (store_id, event)
);

-- 宛先。ログインする人か、メールアドレスだけの宛先（店の共用メール・請求の担当）
CREATE TABLE IF NOT EXISTS business.alert_recipients (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id   uuid NOT NULL REFERENCES business.organizations(id) ON DELETE CASCADE,
  -- NULL は事業者の全店と、請求など事業者そのものの通知
  store_id          uuid NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  member_id         uuid NULL REFERENCES business.members(id) ON DELETE CASCADE,
  email             extensions.citext NULL,
  -- 受け取る出来事。空ならすべて
  events            text[] NOT NULL DEFAULT '{}',
  -- 打ち間違えたアドレスへ客の予約を送らないよう、確認が済むまで送らない
  verify_token_hash text NULL UNIQUE,
  verified_at       timestamptz NULL,
  -- 届かなくなった・本人が止めた
  stopped_at        timestamptz NULL,
  stop_reason       text NULL,
  created_by        uuid NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT business_alert_recipients_target_check CHECK ((member_id IS NULL) <> (email IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_business_alert_recipients_target
  ON business.alert_recipients (organization_id, COALESCE(store_id, '00000000-0000-0000-0000-000000000000'::uuid),
                                COALESCE(member_id::text, lower(email::text)));

-- 送った 1 通ずつ。channel = 'screen' の行が、画面の «通知» の一覧になる
CREATE TABLE IF NOT EXISTS business.alert_deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES business.organizations(id) ON DELETE CASCADE,
  store_id        uuid NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  event           text NOT NULL,
  channel         text NOT NULL CHECK (channel IN ('screen', 'push', 'email')),
  -- 画面の通知はログインした人へ、メールは宛先へ。店の端末あてはどちらも NULL
  member_id       uuid NULL REFERENCES business.members(id) ON DELETE CASCADE,
  recipient_id    uuid NULL REFERENCES business.alert_recipients(id) ON DELETE SET NULL,
  -- 同じ出来事を同じ相手へ 2 度送らない鍵（出来事 + 対象 + 相手）
  dedupe_key      text NOT NULL,
  -- 差し込む値（姓・人数・日時・開く先）。⚠️ 電話・フルネーム・アレルギーを入れない
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'skipped')),
  error_code      text NULL,
  -- 夜の間に貯めて、朝にまとめて送るとき
  send_after      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz NULL,
  read_at         timestamptz NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_business_alert_deliveries_dedupe UNIQUE (channel, dedupe_key)
);
CREATE INDEX IF NOT EXISTS idx_business_alert_deliveries_queue ON business.alert_deliveries (send_after) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS idx_business_alert_deliveries_member
  ON business.alert_deliveries (member_id, created_at DESC) WHERE channel = 'screen';
CREATE INDEX IF NOT EXISTS idx_business_alert_deliveries_store
  ON business.alert_deliveries (store_id, created_at DESC) WHERE channel = 'screen';

-- 画面を閉じていても届く通知の宛先（Web Push）。端末か、ログインした人のどちらかに付く
CREATE TABLE IF NOT EXISTS business.push_subscriptions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  device_id   uuid NULL REFERENCES business.devices(id) ON DELETE CASCADE,
  member_id   uuid NULL REFERENCES business.members(id) ON DELETE CASCADE,
  endpoint    text NOT NULL UNIQUE,
  keys        jsonb NOT NULL,
  -- 受け取る通知の種類。空ならすべて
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
  -- partner: つなぐ相手のシステム / store: 店が自分で使う
  kind         text NOT NULL DEFAULT 'partner' CHECK (kind IN ('partner', 'store')),
  environment  text NOT NULL DEFAULT 'test' CHECK (environment IN ('test', 'live')),
  key_prefix   text NOT NULL,
  key_hash     text NOT NULL UNIQUE,
  -- 外部向けの仕様書の語。店の権限への読み替えは shared/domain/partnerScopes.ts（この一覧と同じ）
  scopes       text[] NOT NULL DEFAULT '{}' CHECK (scopes <@ ARRAY['reservations:read', 'tables:write', 'guest.phone:read', 'guest.notes:read', 'tickets:write', 'embed:launch']::text[]),
  -- 空なら接続元を限らない。cidr[] は API の型に載らないので text[] で持ち、書式だけ DB で確かめる
  allowed_cidrs text[] NOT NULL DEFAULT '{}' CHECK (allowed_cidrs::cidr[] IS NOT NULL),
  last_used_at timestamptz NULL,
  last_used_ip inet NULL,
  expires_at   timestamptz NULL,
  revoked_at   timestamptz NULL,
  revoked_by   uuid NULL,
  revoke_reason text NULL,
  created_by   uuid NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_api_keys_store ON business.api_keys (store_id) WHERE revoked_at IS NULL;

-- ------------------------------------------------------------------------------
-- 店の人が自分の AI をつなぐ（認可サーバーはこの API が持つ）
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS business.oauth_clients (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 登録の方式によっては https の URL そのもの
  client_id     text NOT NULL UNIQUE,
  registration  text NOT NULL CHECK (registration IN ('cimd', 'dcr', 'manual')),
  display_name  text NOT NULL,
  redirect_uris text[] NOT NULL,
  metadata      jsonb NOT NULL DEFAULT '{}'::jsonb,
  is_verified   boolean NOT NULL DEFAULT false,
  blocked_at    timestamptz NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- つないだ人の権限を超えない。その人を止めれば、つないだ AI も止まる
CREATE TABLE IF NOT EXISTS business.ai_connections (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES business.organizations(id) ON DELETE RESTRICT,
  member_id       uuid NOT NULL REFERENCES business.members(id) ON DELETE RESTRICT,
  oauth_client_id uuid NOT NULL REFERENCES business.oauth_clients(id) ON DELETE RESTRICT,
  scopes          text[] NOT NULL,
  expires_at      timestamptz NOT NULL,
  last_used_at    timestamptz NULL,
  revoked_at      timestamptz NULL,
  revoked_by      uuid NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_ai_connections_member ON business.ai_connections (member_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_business_ai_connections_org ON business.ai_connections (organization_id, created_at DESC);
CREATE TABLE IF NOT EXISTS business.ai_connection_stores (
  ai_connection_id uuid NOT NULL REFERENCES business.ai_connections(id) ON DELETE CASCADE,
  store_id         uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  PRIMARY KEY (ai_connection_id, store_id)
);
CREATE INDEX IF NOT EXISTS idx_business_ai_connection_stores_store ON business.ai_connection_stores (store_id);

-- 認可コード・更新トークン・同意の途中経過。値はハッシュだけ
CREATE TABLE IF NOT EXISTS business.oauth_artifacts (
  kind        text NOT NULL,
  id_hash     text NOT NULL,
  grant_id    text NULL,
  payload     jsonb NOT NULL,
  consumed_at timestamptz NULL,
  expires_at  timestamptz NULL,
  PRIMARY KEY (kind, id_hash)
);
CREATE INDEX IF NOT EXISTS idx_business_oauth_artifacts_grant ON business.oauth_artifacts (grant_id) WHERE grant_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_business_oauth_artifacts_expires ON business.oauth_artifacts (expires_at);

-- ------------------------------------------------------------------------------
-- 操作の履歴（予約以外の設定・権限・請求の変更）。予約の履歴は booking.reservation_events
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS business.audit_logs (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- 事業者や店を消しても履歴は残す
  organization_id uuid NOT NULL REFERENCES business.organizations(id) ON DELETE RESTRICT,
  store_id        uuid NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  actor_kind      text NOT NULL CHECK (actor_kind IN ('member', 'staff', 'api_key', 'ai', 'operator', 'system')),
  actor_id        uuid NULL,
  actor_name      text NULL,
  -- AI や埋め込みを動かした人（所属かスタッフの ID）
  on_behalf_of    uuid NULL,
  -- その場で許した店長（step_up_approvals.id）
  approval_id     uuid NULL,
  action          text NOT NULL,
  target_type     text NOT NULL,
  target_id       text NULL,
  -- 断った操作も残す（権限の無い操作が続いていることに気づけるように）
  result          text NOT NULL DEFAULT 'ok' CHECK (result IN ('ok', 'denied', 'failed')),
  -- 変更前後。⚠️ 個人情報・秘密の値は入れない（項目名だけ残す）
  detail          jsonb NOT NULL DEFAULT '{}'::jsonb,
  device_id       uuid NULL,
  -- どの AI の接続・鍵から来たか / どのログインから来たか
  client_ref      uuid NULL,
  session_ref     uuid NULL,
  request_id      text NULL,
  ip              inet NULL,
  user_agent      text NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_audit_logs_org ON business.audit_logs (organization_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_business_audit_logs_store ON business.audit_logs (store_id, created_at DESC);

-- 権限を外すだけだと、所有者のロールでつないだときに書き換えられる。証拠になる表はトリガーでも断る
CREATE OR REPLACE FUNCTION business.reject_change() RETURNS trigger
  LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;
DROP TRIGGER IF EXISTS business_audit_logs_append_only ON business.audit_logs;
CREATE TRIGGER business_audit_logs_append_only BEFORE UPDATE OR DELETE ON business.audit_logs
  FOR EACH ROW EXECUTE FUNCTION business.reject_change();
DROP TRIGGER IF EXISTS business_audit_logs_no_truncate ON business.audit_logs;
CREATE TRIGGER business_audit_logs_no_truncate BEFORE TRUNCATE ON business.audit_logs
  FOR EACH STATEMENT EXECUTE FUNCTION business.reject_change();

-- 規約への同意。どの版の、どの文に、だれが同意したか。追記だけ
CREATE TABLE IF NOT EXISTS business.agreements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES business.organizations(id) ON DELETE RESTRICT,
  kind            text NOT NULL CHECK (kind IN ('terms', 'privacy', 'data_processing', 'payments', 'ads', 'voice')),
  version         text NOT NULL,
  text_sha256     text NOT NULL CHECK (text_sha256 ~ '^[0-9a-f]{64}$'),
  user_id         uuid NOT NULL,
  -- 同意したときの名前。あとで所属から外れても残す
  signer_name     text NOT NULL,
  ip              inet NULL,
  user_agent      text NULL,
  agreed_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_business_agreements UNIQUE (organization_id, kind, version)
);
DROP TRIGGER IF EXISTS business_agreements_append_only ON business.agreements;
CREATE TRIGGER business_agreements_append_only BEFORE UPDATE OR DELETE ON business.agreements
  FOR EACH ROW EXECUTE FUNCTION business.reject_change();
DROP TRIGGER IF EXISTS business_agreements_no_truncate ON business.agreements;
CREATE TRIGGER business_agreements_no_truncate BEFORE TRUNCATE ON business.agreements
  FOR EACH STATEMENT EXECUTE FUNCTION business.reject_change();

-- 書き出した記録。理由を必ず残し、客の情報なら店長以上へ通知する。ファイルが出来上がったときに 1 行足す
CREATE TABLE IF NOT EXISTS business.export_logs (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL REFERENCES business.organizations(id) ON DELETE RESTRICT,
  store_id        uuid NULL REFERENCES business.stores(id) ON DELETE RESTRICT,
  member_id       uuid NULL REFERENCES business.members(id) ON DELETE SET NULL,
  kind            text NOT NULL CHECK (kind IN ('guests', 'reservations', 'menus', 'analytics', 'billing', 'payouts', 'audit', 'all')),
  period_from     date NULL,
  period_to       date NULL,
  reason          text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 500),
  row_count       integer NOT NULL CHECK (row_count >= 0),
  -- 受け取るファイル（非公開バケットのパス）と、受け取れる期限。期限を過ぎたらファイルだけを消す
  file_path       text NULL,
  expires_at      timestamptz NULL,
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

-- 問い合わせ
CREATE TABLE IF NOT EXISTS business.support_threads (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- 店の人が読み上げられる短い番号
  code            text NOT NULL UNIQUE,
  organization_id uuid NOT NULL REFERENCES business.organizations(id) ON DELETE CASCADE,
  store_id        uuid NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  subject         text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 200),
  -- open: 運営の番 / waiting: 店の返事待ち / closed
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'waiting', 'closed')),
  -- どの画面の・どの版で困ったか
  screen          text NULL,
  app_version     text NULL,
  created_by      uuid NOT NULL,
  assigned_to     uuid NULL REFERENCES business.operators(user_id) ON DELETE SET NULL,
  last_message_at timestamptz NOT NULL DEFAULT now(),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_support_threads_org ON business.support_threads (organization_id, last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_business_support_threads_open ON business.support_threads (last_message_at) WHERE status = 'open';
CREATE TABLE IF NOT EXISTS business.support_messages (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  thread_id     uuid NOT NULL REFERENCES business.support_threads(id) ON DELETE CASCADE,
  author_kind   text NOT NULL CHECK (author_kind IN ('member', 'operator', 'system')),
  author_id     uuid NULL,
  author_name   text NULL,
  body          text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 5000),
  attachment_paths text[] NOT NULL DEFAULT '{}',
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_business_support_messages_thread ON business.support_messages (thread_id, created_at);

-- 店が運営に «自分の店の画面を見てよい» と許した時間。これが無い間、運営に客の情報は見えない
CREATE TABLE IF NOT EXISTS business.support_grants (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id     uuid NOT NULL REFERENCES business.stores(id) ON DELETE CASCADE,
  thread_id    uuid NULL REFERENCES business.support_threads(id) ON DELETE SET NULL,
  granted_by   uuid NOT NULL,
  -- 客の氏名・連絡先まで見せるか
  includes_guests boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz NULL,
  CONSTRAINT business_support_grants_length_check
    CHECK (expires_at > created_at AND expires_at <= created_at + interval '60 minutes')
);
CREATE INDEX IF NOT EXISTS idx_business_support_grants_store ON business.support_grants (store_id, expires_at DESC);

-- 店向けの紹介ページからの申込み・問い合わせ。まだ店も本人の確認も無い人なので、support_threads とは分ける
CREATE TABLE IF NOT EXISTS business.leads (
  -- フォームを開いたときに画面が作る。2 回送られても 1 件にする
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_name     text NULL CHECK (char_length(store_name) BETWEEN 1 AND 100),
  contact_name   text NULL CHECK (char_length(contact_name) BETWEEN 1 AND 50),
  email          extensions.citext NULL,
  phone_e164     text NULL CHECK (phone_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  message        text NULL CHECK (char_length(message) <= 1000),
  language       text NOT NULL DEFAULT 'ja',
  -- どこから来たか。referrer_host は相手のサイトの名前だけ（URL には検索語や個人の情報が入りうる）
  landing_path   text NULL CHECK (char_length(landing_path) <= 200),
  referrer_host  text NULL CHECK (char_length(referrer_host) <= 200),
  utm            jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- 個人情報の取り扱いに同意した時刻と、そのときの文の版
  consented_at   timestamptz NOT NULL,
  privacy_version text NOT NULL,
  status         text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_progress', 'won', 'lost', 'spam')),
  assigned_to    uuid NULL REFERENCES business.operators(user_id) ON DELETE SET NULL,
  operator_note  text NULL CHECK (char_length(operator_note) <= 4000),
  -- 人が初めて返した時刻。自動の受付メールでは入れない（«最初の返事まで» の時間を数えるため）
  first_replied_at timestamptz NULL,
  -- 使い始めた店
  store_id       uuid NULL REFERENCES business.stores(id) ON DELETE SET NULL,
  received_at    timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  -- この時刻を過ぎたら、だれかが分かる項目を消す。受けた時刻・返した時刻・結果は残す
  purge_after    timestamptz NULL,
  purged_at      timestamptz NULL,
  CONSTRAINT business_leads_purge_check CHECK (
    CASE WHEN purged_at IS NULL THEN num_nulls(store_name, contact_name, email) = 0
         ELSE num_nonnulls(store_name, contact_name, email, phone_e164, message, operator_note) = 0 END),
  CONSTRAINT business_leads_reply_check CHECK (first_replied_at >= received_at)
);
CREATE INDEX IF NOT EXISTS idx_business_leads_status ON business.leads (status, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_business_leads_purge ON business.leads (purge_after) WHERE purged_at IS NULL;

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

COMMENT ON SCHEMA business IS '店舗向け: 事業者・店舗・所属・権限・ログイン・共用端末・鍵・通知・監査。店舗マスターは restaurants が正';
COMMENT ON TABLE business.stores IS '業務で使う店の単位。店名・住所・位置は restaurants を正とし、ここへ複製しない';
COMMENT ON COLUMN business.stores.verification_status IS '店舗認証。verified の行は 1 店につき 1 つだけ（部分一意索引）';
COMMENT ON COLUMN business.stores.draft_links IS '現在の運営者（認証済みで営業中の店舗）でない間の、店舗の入力の下書き。phone・website・profile のほかに、social（SNS のアカウント。{kind, url, hidden}）と posts（SNS の投稿。{provider, id, url, item または category}）を置く。認証の完了と再開のときに反映し、登録できない投稿だけを残す';
COMMENT ON COLUMN business.stores.status IS '店の契約単位の状態。一般向けの «閉店» は restaurants.closed_at が正で、運営が認めたときに一緒に立てる';
COMMENT ON TABLE business.member_roles IS 'オーナーが 0 人になる変更は確定のときに断る（制約名 business_last_owner）';
COMMENT ON TABLE business.leads IS '⚠️ 個人情報。中身をログ・Issue・チャットへ出さない。通知には ID だけを入れる';
COMMENT ON TABLE business.audit_logs IS '追記だけ。更新・削除・TRUNCATE を断る（トリガー）';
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
REVOKE UPDATE, DELETE ON business.agreements FROM app_api_rw;
REVOKE UPDATE, DELETE ON business.export_logs FROM app_api_rw;
