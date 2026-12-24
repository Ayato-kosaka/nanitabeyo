-- ==============================================================================
-- 20261224T0600_make_static_masters_editable.sql
-- #2194 スプレッドシートで管理していた読み取り専用マスタの正を、この DB の表へ移す
--       （config / roles / permissions / role_permissions / user_roles / prompt_families / prompt_variants）
-- ==============================================================================
-- 【設計】
-- - 新しい表は作らない。7 表とも 2025 年から同じ列でここにあり、API の型もこの表から作っている。
--   別のスキーマに作り直すと、同じマスタの置き場所が 2 つになる。
-- - 一般向けの表と同じスキーマに置くので、値は環境ごとに別になる（開発の値を直しても本番は変わらない）。
-- - 値は Supabase の表の画面で直接直す。API を通らないため、値の検査・更新者・履歴はすべて DB の側で持つ。
-- - API は読むだけ。例外はアカウント削除で、本人の user_roles を消す（users.repository.ts）。
-- - 公開するのは config だけ（API が JSON へ書き出す）。ほかの 6 表は外へ出さない。
--
-- 【既存データへの影響】既にある行の値は変わらない。検査は、これから書く行にだけ効く（NOT VALID）。
--   いま入っている行はスプレッドシートと一致している保証が無いので、取り込み
--   （scripts/static-master/import_static_master.py）が値を揃えたあとに VALIDATE する。
--
-- 【ロールバック】enum の値は消せない（残っても害は無い）。
--   DROP TRIGGER IF EXISTS static_master_stamp ON <7 表>;  DROP TRIGGER IF EXISTS static_master_record ON <7 表>;
--   DROP TABLE IF EXISTS static_master_changes;
--   DROP FUNCTION IF EXISTS trg_static_master_stamp(), trg_static_master_record(), trg_static_master_append_only();
--   ALTER TABLE <7 表> DROP COLUMN IF EXISTS updated_at, DROP COLUMN IF EXISTS updated_by;
--   制約は <表>_*_check を DROP CONSTRAINT する
-- ==============================================================================

-- スプレッドシートの prompt_families.purpose は、この enum に無い値で運用されていた
ALTER TYPE prompt_families_purpose ADD VALUE IF NOT EXISTS 'dish_category_recommendations';

BEGIN;

-- ------------------------------------------------------------------------------
-- 更新日時と更新者
-- ------------------------------------------------------------------------------
ALTER TABLE config           ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE config           ADD COLUMN IF NOT EXISTS updated_by text NOT NULL DEFAULT current_user;
ALTER TABLE roles            ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE roles            ADD COLUMN IF NOT EXISTS updated_by text NOT NULL DEFAULT current_user;
ALTER TABLE permissions      ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE permissions      ADD COLUMN IF NOT EXISTS updated_by text NOT NULL DEFAULT current_user;
ALTER TABLE role_permissions ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE role_permissions ADD COLUMN IF NOT EXISTS updated_by text NOT NULL DEFAULT current_user;
ALTER TABLE user_roles       ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE user_roles       ADD COLUMN IF NOT EXISTS updated_by text NOT NULL DEFAULT current_user;
ALTER TABLE prompt_families  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE prompt_families  ADD COLUMN IF NOT EXISTS updated_by text NOT NULL DEFAULT current_user;
ALTER TABLE prompt_variants  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE prompt_variants  ADD COLUMN IF NOT EXISTS updated_by text NOT NULL DEFAULT current_user;

-- ------------------------------------------------------------------------------
-- 値の検査
-- ------------------------------------------------------------------------------
-- 表の画面で直したときに、その場で断るため。「TRUE」のような書き方は API が真と読まず、
-- メンテナンスにしたつもりで動き続ける。キーの名前の付け方で見分けるので、同じ付け方の新しいキーにも効く
ALTER TABLE config DROP CONSTRAINT IF EXISTS config_key_check;
ALTER TABLE config ADD CONSTRAINT config_key_check CHECK (key ~ '^[A-Za-z][A-Za-z0-9_]{0,99}$') NOT VALID;
ALTER TABLE config DROP CONSTRAINT IF EXISTS config_value_check;
ALTER TABLE config ADD CONSTRAINT config_value_check CHECK (
  char_length(value) <= 10000
  AND value !~ '^\s|\s$'
  AND CASE
    WHEN key ~ '^is_|_enabled$|^v1_enable_' THEN value IN ('true', 'false')
    WHEN key ~ '_log_level$' THEN value IN ('verbose', 'debug', 'log', 'warn', 'error')
    WHEN key = 'minimum_supported_version' THEN value ~ '^[0-9]+\.[0-9]+\.[0-9]+$'
    WHEN key ~ '_(number|ms)$' THEN value ~ '^[1-9][0-9]{0,8}$'
    WHEN key ~ '^dish_category_recommendation_' THEN value ~ '^[0-9]{1,4}(\.[0-9]{1,8})?$'
    WHEN key ~ '_CATEGORY_IDS$' THEN value ~ '^(Q[0-9]+(,Q[0-9]+)*)?$'
    ELSE true
  END
) NOT VALID;

ALTER TABLE roles DROP CONSTRAINT IF EXISTS roles_name_check;
ALTER TABLE roles ADD CONSTRAINT roles_name_check CHECK (name ~ '^[a-z][a-z0-9_-]{0,49}$') NOT VALID;
ALTER TABLE permissions DROP CONSTRAINT IF EXISTS permissions_name_check;
ALTER TABLE permissions ADD CONSTRAINT permissions_name_check CHECK (name ~ '^[a-z][a-z0-9._-]{0,99}$') NOT VALID;

ALTER TABLE prompt_families DROP CONSTRAINT IF EXISTS prompt_families_weight_check;
ALTER TABLE prompt_families ADD CONSTRAINT prompt_families_weight_check CHECK (weight BETWEEN 0 AND 10000) NOT VALID;
ALTER TABLE prompt_variants DROP CONSTRAINT IF EXISTS prompt_variants_variant_number_check;
ALTER TABLE prompt_variants ADD CONSTRAINT prompt_variants_variant_number_check CHECK (variant_number >= 1) NOT VALID;
-- 番号の一番大きい版がそのまま使われるので、書きかけの空の版を入れると推薦が止まる
ALTER TABLE prompt_variants DROP CONSTRAINT IF EXISTS prompt_variants_prompt_text_check;
ALTER TABLE prompt_variants ADD CONSTRAINT prompt_variants_prompt_text_check CHECK (btrim(prompt_text) <> '') NOT VALID;

-- ------------------------------------------------------------------------------
-- 変更の履歴（追記だけ）
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS static_master_changes (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  table_name text NOT NULL,
  operation  text NOT NULL CHECK (operation IN ('INSERT', 'UPDATE', 'DELETE')),
  -- 変える前と後の行。元に戻すときは before の値を書き直す
  -- 管理用の権限を持っていた人がアカウントを消すと、その ID だけは、権限の記録としてここに残る
  before     jsonb NULL,
  after      jsonb NULL,
  changed_by text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT static_master_changes_rows_check CHECK (
    (operation = 'INSERT') = (before IS NULL) AND (operation = 'DELETE') = (after IS NULL)
  )
);
CREATE INDEX IF NOT EXISTS idx_static_master_changes_table ON static_master_changes (table_name, changed_at DESC);

-- 更新者は、書く側が app.actor に名前を入れていればそれ、無ければ接続したロール
-- （Supabase の表の画面は postgres。画面に入れるのはプロジェクトの持ち主だけ）
CREATE OR REPLACE FUNCTION trg_static_master_stamp() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND to_jsonb(NEW) - ARRAY['updated_at', 'updated_by'] = to_jsonb(OLD) - ARRAY['updated_at', 'updated_by'] THEN
    NEW.updated_at := OLD.updated_at;
    NEW.updated_by := OLD.updated_by;
  ELSE
    NEW.updated_at := now();
    NEW.updated_by := coalesce(nullif(current_setting('app.actor', true), ''), current_user);
  END IF;
  RETURN NEW;
END $$;

-- 履歴の表は、変えた表と同じスキーマにある。接続の search_path に頼らない
CREATE OR REPLACE FUNCTION trg_static_master_record() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW IS NOT DISTINCT FROM OLD THEN
    RETURN NULL;
  END IF;
  EXECUTE format(
    'INSERT INTO %I.static_master_changes (table_name, operation, before, after, changed_by) VALUES ($1, $2, $3, $4, $5)',
    TG_TABLE_SCHEMA
  ) USING
    TG_TABLE_NAME::text,
    TG_OP,
    CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END,
    CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END,
    coalesce(nullif(current_setting('app.actor', true), ''), current_user);
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION trg_static_master_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege';
END $$;

DROP TRIGGER IF EXISTS static_master_changes_append_only ON static_master_changes;
CREATE TRIGGER static_master_changes_append_only BEFORE UPDATE OR DELETE ON static_master_changes
  FOR EACH ROW EXECUTE FUNCTION trg_static_master_append_only();
DROP TRIGGER IF EXISTS static_master_changes_no_truncate ON static_master_changes;
CREATE TRIGGER static_master_changes_no_truncate BEFORE TRUNCATE ON static_master_changes
  FOR EACH STATEMENT EXECUTE FUNCTION trg_static_master_append_only();

-- ------------------------------------------------------------------------------
-- 7 表に同じトリガーと権限を付ける
-- ------------------------------------------------------------------------------
ALTER TABLE static_master_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON static_master_changes FROM PUBLIC, anon, authenticated;
-- 番号を外から進められると、履歴の番号が飛び、行が消されたように見える
REVOKE ALL ON SEQUENCE static_master_changes_id_seq FROM PUBLIC, anon, authenticated;

DO $$
DECLARE
  master text;
  writer text;
BEGIN
  FOREACH master IN ARRAY ARRAY[
    'config', 'roles', 'permissions', 'role_permissions', 'user_roles', 'prompt_families', 'prompt_variants'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', master);
    -- Supabase は新しい表に anon / authenticated の権限を自動で付ける。ポリシーが無いので行は見えないが、
    -- 後からポリシーを 1 つ足しただけで外から書ける状態になるため、権限ごと外す
    EXECUTE format('REVOKE ALL ON %I FROM PUBLIC, anon, authenticated', master);
    EXECUTE format('DROP TRIGGER IF EXISTS static_master_stamp ON %I', master);
    EXECUTE format(
      'CREATE TRIGGER static_master_stamp BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION trg_static_master_stamp()',
      master
    );
    EXECUTE format('DROP TRIGGER IF EXISTS static_master_record ON %I', master);
    EXECUTE format(
      'CREATE TRIGGER static_master_record AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION trg_static_master_record()',
      master
    );
    EXECUTE format('COMMENT ON COLUMN %I.updated_at IS %L', master, '最後に値が変わった日時。自動で入る');
    EXECUTE format('COMMENT ON COLUMN %I.updated_by IS %L', master, '最後に変えた人か処理。自動で入る（表の画面から直すと postgres）');
  END LOOP;

  -- 履歴はトリガーが「変えた人の権限」で書く。user_roles を消せる API のロールに履歴の追記を許しておかないと、
  -- アカウント削除が丸ごと失敗する。ロールの名前は環境で違うので、いまの権限から引く
  FOR writer IN
    SELECT DISTINCT acl.grantee::regrole::text
    FROM pg_class c, aclexplode(c.relacl) AS acl
    WHERE c.oid = 'user_roles'::regclass AND acl.privilege_type = 'DELETE' AND acl.grantee NOT IN (0, c.relowner)
  LOOP
    EXECUTE format('GRANT INSERT ON static_master_changes TO %s', writer);
  END LOOP;

  -- 業務スキーマの migration より先に当てることもあるので、ロールが無ければ飛ばす
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_api_rw') THEN
    GRANT SELECT ON config, roles, permissions, role_permissions, user_roles, prompt_families, prompt_variants TO app_api_rw;
    GRANT DELETE ON user_roles TO app_api_rw;
    GRANT INSERT ON static_master_changes TO app_api_rw;
  END IF;
END $$;

COMMENT ON TABLE config IS 'アプリと API の動作を決める設定値。ここが正で、表の画面で直す。API は 5 分以内、アプリは書き出しと CDN のキャッシュのあとに変わる。公開の JSON にも載るので、秘密の値を入れない';
COMMENT ON COLUMN config.value IS '設定値。形の合わない値は保存できない（config_value_check）';
COMMENT ON COLUMN config.description IS '設定内容の補足説明（任意）。公開の JSON には載らない';
COMMENT ON TABLE user_roles IS 'ユーザーに割り当てられたロール（多対多）。ここが正で、API は 5 分以内に従う。公開しない';
COMMENT ON TABLE static_master_changes IS '読み取り専用マスタ 7 表の変更の履歴。追記だけで、更新・削除・TRUNCATE を断る（トリガー）';
COMMENT ON COLUMN static_master_changes.changed_by IS '書く側が app.actor に入れた名前。無ければ接続したロール';

COMMIT;
