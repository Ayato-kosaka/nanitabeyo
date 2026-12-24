-- #2194 手元の Postgres を «Supabase のプロジェクトを作った直後» と同じ形にする。
--
-- 【設計】migration は Supabase が最初から持っているもの（extensions スキーマ・auth.uid()・
-- anon / authenticated ロール）を前提に書かれている。本物を立てずに migration を先頭から流すため、
-- **migration が実際に触っている物だけ**を同じ名前と型で置く。Auth の API や Realtime の代わりにはならない。
-- ロールは DB ではなくサーバー全体に付くので、何度流しても通る形にする。
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated', 'service_role', 'app_api_rw'] LOOP
    BEGIN
      EXECUTE format('CREATE ROLE %I NOLOGIN', r);
    EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
    END;
  END LOOP;
END $$;

CREATE SCHEMA IF NOT EXISTS extensions;
CREATE SCHEMA IF NOT EXISTS auth;
CREATE TABLE IF NOT EXISTS auth.users (
  id           uuid PRIMARY KEY,
  email        text NULL,
  is_anonymous boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
GRANT USAGE ON SCHEMA extensions, auth TO anon, authenticated, service_role;
