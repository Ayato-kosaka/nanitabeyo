-- ==============================================================================
-- #2197 API の接続ロールを、業務スキーマの権限のまとまり（app_api_rw）へ入れる
--
-- app_api_rw 自体と、各スキーマへの GRANT は migration 側が作る。
-- ここは «どのログインロールが API か» だけを持つ（環境ごとに名前が違うため）。
-- BYPASSRLS は所属では受け継がれないので、ログインロール側に付いている必要がある。
-- ==============================================================================
DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['prisma_prod_rw', 'prisma_dev', 'api_dev'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('GRANT app_api_rw TO %I', r);
    END IF;
  END LOOP;
END $$;
