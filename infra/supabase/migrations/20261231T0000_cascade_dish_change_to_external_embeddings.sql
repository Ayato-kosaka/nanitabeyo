-- ==============================================================================
-- 20261231T0000_cascade_dish_change_to_external_embeddings.sql
-- #2375 SNS の投稿の料理を変更したとき、埋め込みの表の料理も自動で変わるようにする
-- ==============================================================================
-- 【理由】dish_media_external_embeddings は dish_media と同じ dish_id を持ち、2 列の外部キーで一致を保証する。
--   ON UPDATE の指定が無いため、dish_media.dish_id を変更すると 23503 で拒否される。
--   料理カテゴリーの整理は、SNS の投稿がある料理でここに当たり、途中で停止する。
--
-- 【流し方】利用の少ない時間に流す。外部キーの張り直しは、dish_media と埋め込みの表の、両方の読み書きを一時的に止める。
--   長い取引があると、2 秒待った後に lock timeout（55P03）で停止する。その場合は、このファイルをもう一度流す。
--
-- 【既存データへの影響】なし。行は変わらない。
--
-- 【ロールバック】不具合の修正のため、通常は戻さない。
--   ALTER TABLE dish_media_external_embeddings
--     DROP CONSTRAINT IF EXISTS dmee_dish_media_dish_fk,
--     ADD CONSTRAINT dmee_dish_media_dish_fk
--       FOREIGN KEY (dish_media_id, dish_id) REFERENCES dish_media (id, dish_id) ON DELETE CASCADE;
-- ==============================================================================

-- ロックを待っている間、後から来た読み書きも、すべてその後ろで待つ。長い取引の終わりまで待たせないため、上限を置く
SET lock_timeout = '2s';

-- 外部キーの無い時間を作らないため、置き換えを 1 つの文にまとめる
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'dish_media_external_embeddings'::regclass
      AND conname = 'dmee_dish_media_dish_fk' AND confupdtype = 'c'
  ) THEN
    -- API は dish_media → 埋め込みの表の順でロックを取る。ALTER TABLE は逆の順で取るため、先に同じ順で取り、deadlock を防ぐ
    LOCK TABLE dish_media, dish_media_external_embeddings IN ACCESS EXCLUSIVE MODE;
    ALTER TABLE dish_media_external_embeddings DROP CONSTRAINT IF EXISTS dmee_dish_media_dish_fk;
    ALTER TABLE dish_media_external_embeddings
      ADD CONSTRAINT dmee_dish_media_dish_fk
      FOREIGN KEY (dish_media_id, dish_id) REFERENCES dish_media (id, dish_id)
      ON UPDATE CASCADE ON DELETE CASCADE NOT VALID;
  END IF;
END $$;

-- 既存の行の確認は、投稿の書き込みを止めないロックで行うため、上と分ける。確認済みの場合は何もしない
ALTER TABLE dish_media_external_embeddings VALIDATE CONSTRAINT dmee_dish_media_dish_fk;

RESET lock_timeout;
