-- ==============================================================================
-- 20261231T0500_create_restaurant_media_stops.sql
-- #2375 運営が掲載を停止した写真・動画と、SNS の投稿の記録
-- ==============================================================================
-- 【設計】
-- - 写真・投稿の行と、品目との対応から独立させる。品目を削除しても、停止の記録を残すため。
-- - 登録・表示に戻す・複製の前に、API が必ず照合する。
-- - owner_store_id は business.stores.id。外部キーを付けない理由は 20261231T0200 と同じ。
--
-- 【流し方】20261224T0000（app_api_rw を作る）をこのファイルより後に流した DB では、このファイルと 20261231T0200 をもう一度流す。
--   流すまでの間、app_api_rw にはこの表の権限が無い。
--
-- 【既存データへの影響】なし（新しい表）。
--
-- 【ロールバック】停止の記録が失われ、停止した写真・投稿の再登録を拒否できなくなる。
--   DROP TABLE IF EXISTS restaurant_media_stops;
-- ==============================================================================

-- ロックを待つ時間の上限。理由は 20261231T0000 と同じ。停止した場合は、このファイルをもう一度流す
SET lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS restaurant_media_stops (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  restaurant_id       uuid NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
  -- 店舗が登録した写真・動画の場合: 店舗とファイルの場所
  owner_store_id      uuid NULL,
  media_path          text NULL,
  -- SNS の投稿の場合: サービスと投稿の ID。その店舗マスターの、すべての料理での登録を止める
  provider            text NULL,
  external_content_id text NULL,
  reason              text NULL CHECK (reason IS NULL OR char_length(reason) <= 1000),
  stopped_by          uuid NULL,
  stopped_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT restaurant_media_stops_target_check CHECK (
    (owner_store_id IS NOT NULL AND media_path IS NOT NULL AND provider IS NULL AND external_content_id IS NULL)
    OR (owner_store_id IS NULL AND media_path IS NULL AND provider IS NOT NULL AND external_content_id IS NOT NULL)
  )
);

-- 途中で停止しても、クライアントに開いた表を残さないため、索引より先に権限を絞る
ALTER TABLE restaurant_media_stops ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON restaurant_media_stops FROM PUBLIC;
DO $$
DECLARE api text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON restaurant_media_stops FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON restaurant_media_stops FROM authenticated;
  END IF;
  -- 停止の解除（行の削除）を運営の画面から行うため、DELETE を許可する。内容の書き換えは許可しない。
  -- ロールをいまの権限から引く理由は 20261231T0200 と同じ
  FOR api IN
    SELECT acl.grantee::regrole::text
    FROM pg_class c, aclexplode(c.relacl) AS acl
    WHERE c.oid = 'restaurant_media_stops'::regclass
      AND acl.privilege_type = 'INSERT' AND acl.grantee NOT IN (0, c.relowner)
      AND acl.grantee::regrole::text <> 'service_role'
    UNION
    SELECT rolname::text FROM pg_roles WHERE rolname = 'app_api_rw'
  LOOP
    EXECUTE format('REVOKE ALL ON restaurant_media_stops FROM %s', api);
    EXECUTE format('GRANT SELECT, INSERT, DELETE ON restaurant_media_stops TO %s', api);
  END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_restaurant_media_stops_file
  ON restaurant_media_stops (owner_store_id, media_path) WHERE owner_store_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_restaurant_media_stops_post
  ON restaurant_media_stops (restaurant_id, provider, external_content_id) WHERE provider IS NOT NULL;

COMMENT ON TABLE restaurant_media_stops IS '運営が停止した写真・動画（店舗とファイルの場所）と SNS の投稿（店舗マスターと投稿の ID）。行がある間は、登録・表示に戻す・複製を拒否する';

RESET lock_timeout;
