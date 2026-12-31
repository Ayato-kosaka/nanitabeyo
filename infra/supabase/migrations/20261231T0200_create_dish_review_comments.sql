-- ==============================================================================
-- 20261231T0200_create_dish_review_comments.sql
-- #2375 レビューへのコメントと返信。利用者と、店舗の公式アカウントが、同じ表に書く
-- ==============================================================================
-- 【設計】
-- - 書き込みは API だけが行う。RLS は有効にし、ポリシーは作らない。
-- - owner_store_id は business.stores.id。業務用のスキーマが無い DB でも動作させるため、外部キーを付けない。
--
-- 【流し方】20261224T0000（app_api_rw を作る）をこのファイルより後に流した DB では、このファイルと 20261231T0500 をもう一度流す。
--   流すまでの間、app_api_rw にはこの表の権限が無い。
--
-- 【既存データへの影響】なし（新しい表）。
--
-- 【ロールバック】コメントと返信が失われる。通報の対象（20261231T0300）を先に戻す。
--   DROP TABLE IF EXISTS dish_review_comments;
-- ==============================================================================

-- ロックを待つ時間の上限。理由は 20261231T0000 と同じ。停止した場合は、このファイルをもう一度流す
SET lock_timeout = '2s';

CREATE TABLE IF NOT EXISTS dish_review_comments (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dish_review_id    uuid NOT NULL REFERENCES dish_reviews(id) ON DELETE CASCADE,
  -- 名義。どちらか 1 つだけを入れる
  user_id           uuid NULL REFERENCES users(id),
  owner_store_id    uuid NULL,
  -- 返信先のコメント。レビューへの直接の返信は NULL
  parent_comment_id uuid NULL,
  -- 空白だけの本文は登録できない。空白とみなす文字は、半角・全角の空白、改行、ノーブレークスペース（U+00A0）、ゼロ幅スペース（U+200B）
  body              text NOT NULL CHECK (char_length(body) <= 1000 AND body ~ '[^[:space:]\u3000\u00A0\u200B]'),
  -- 実際に書いた人（店舗の名義では従業員。最後に修正した人）。画面には表示しない
  written_by        uuid NOT NULL,
  deleted_at        timestamptz NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  lock_no           integer NOT NULL DEFAULT 0,
  CONSTRAINT dish_review_comments_author_check CHECK ((user_id IS NULL) <> (owner_store_id IS NULL)),
  -- ほかの利用者の名義では書けない
  CONSTRAINT dish_review_comments_writer_check CHECK (user_id IS NULL OR written_by = user_id),
  CONSTRAINT dish_review_comments_parent_check CHECK (parent_comment_id IS NULL OR parent_comment_id <> id),
  CONSTRAINT uq_dish_review_comments_id_review UNIQUE (id, dish_review_id),
  -- 返信先は、同じレビューのコメントに限る
  CONSTRAINT dish_review_comments_parent_fk
    FOREIGN KEY (parent_comment_id, dish_review_id) REFERENCES dish_review_comments (id, dish_review_id)
);

-- 途中で停止しても、クライアントに開いた表を残さないため、索引より先に権限を絞る
ALTER TABLE dish_review_comments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON dish_review_comments FROM PUBLIC;
DO $$
DECLARE api text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON dish_review_comments FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON dish_review_comments FROM authenticated;
  END IF;
  -- 名義と返信先は、登録の後に変更できない。返信先を互いに指す行と、名義の書き換えを防ぐため、変更できる列を 5 つに限る。
  -- written_by は、店舗の返信を修正した従業員を記録するために含める（利用者の名義の行は、writer_check が拒否する）。
  -- 業務スキーマの migration より先に流す DB には app_api_rw が無く、API の接続ロールには、既定の権限で全列の UPDATE と
  -- DELETE が付く。ロールの名前は環境で違うため、この表に書ける権限を持つロールを、いまの権限から引く。
  -- service_role は API の接続に使わないため、ほかの表と同じ権限のままとする
  FOR api IN
    SELECT acl.grantee::regrole::text
    FROM pg_class c, aclexplode(c.relacl) AS acl
    WHERE c.oid = 'dish_review_comments'::regclass
      AND acl.privilege_type = 'INSERT' AND acl.grantee NOT IN (0, c.relowner)
      AND acl.grantee::regrole::text <> 'service_role'
    UNION
    SELECT rolname::text FROM pg_roles WHERE rolname = 'app_api_rw'
  LOOP
    EXECUTE format('REVOKE ALL ON dish_review_comments FROM %s', api);
    EXECUTE format('GRANT SELECT, INSERT ON dish_review_comments TO %s', api);
    EXECUTE format('GRANT UPDATE (body, written_by, deleted_at, updated_at, lock_no) ON dish_review_comments TO %s', api);
  END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS idx_dish_review_comments_review
  ON dish_review_comments (dish_review_id, created_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_dish_review_comments_user
  ON dish_review_comments (user_id) WHERE user_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_dish_review_comments_parent
  ON dish_review_comments (parent_comment_id) WHERE parent_comment_id IS NOT NULL;
-- 店舗からの直接の返信は、レビュー 1 件に 1 件
CREATE UNIQUE INDEX IF NOT EXISTS uq_dish_review_comments_store_reply
  ON dish_review_comments (dish_review_id, owner_store_id)
  WHERE owner_store_id IS NOT NULL AND parent_comment_id IS NULL AND deleted_at IS NULL;

COMMENT ON TABLE dish_review_comments IS 'レビューへのコメントと返信。owner_store_id がある行は、店舗の公式アカウントの名義';

RESET lock_timeout;
