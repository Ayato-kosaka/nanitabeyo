-- #2194 手元の API が使うロール。
--
-- 【設計】postgres（superuser）で繋ぐと、GRANT の書き忘れも «追記だけの表» を書き換える間違いも
-- 手元では通ってしまい、本番で初めて permission denied になる。だから本番のロール（prisma_prod_rw）と
-- 同じ条件 = BYPASSRLS + app_api_rw への所属 + 既存スキーマへの GRANT、で繋ぐ。
DO $$
BEGIN
  BEGIN
    CREATE ROLE nb_api LOGIN BYPASSRLS PASSWORD 'nb_api';
  EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL;
  END;
END $$;
GRANT app_api_rw TO nb_api;
GRANT USAGE ON SCHEMA :"schema", extensions TO nb_api;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA :"schema" TO nb_api;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA :"schema" TO nb_api;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA :"schema" TO nb_api;
