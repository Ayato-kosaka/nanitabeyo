-- ==============================================================================
-- 20261231T0300_allow_comments_in_content_reports.sql
-- #2375 通報の対象に、レビューへのコメントを加える
-- ==============================================================================
-- 【設計】受け付ける値を増やすだけで、API は shared/api/v1/constants/contentReports.ts の値だけを受け付ける。
--   20260826T0300 が同じ制約を張り直すため、そちらの定義もそろえてある（README の規則 6 の例外）。
--
-- 【既存データへの影響】なし。
--
-- 【ロールバック】コメントへの通報がある場合は、先にその行を削除する（承認が要る）。
--   ALTER TABLE content_reports
--     DROP CONSTRAINT IF EXISTS content_reports_target_type_check,
--     ADD CONSTRAINT content_reports_target_type_check CHECK (target_type IN ('dish_media', 'dish_reviews'));
-- ==============================================================================

-- ロックを待つ時間の上限。理由は 20261231T0000 と同じ。停止した場合は、このファイルをもう一度流す
SET lock_timeout = '2s';

-- 途中で停止しても制約の無い状態にしないため、置き換えを 1 つの文にまとめる
ALTER TABLE content_reports
  DROP CONSTRAINT IF EXISTS content_reports_target_type_check,
  ADD CONSTRAINT content_reports_target_type_check
    CHECK (target_type IN ('dish_media', 'dish_reviews', 'dish_review_comments')) NOT VALID;
ALTER TABLE content_reports VALIDATE CONSTRAINT content_reports_target_type_check;

COMMENT ON TABLE content_reports IS
  '投稿（dish_media）・レビュー（dish_reviews）・レビューへのコメント（dish_review_comments）への通報。運営の処理ワークフローの起点。RLS ポリシーを持たず、書き込みは API 経由のみ';
COMMENT ON COLUMN content_reports.target_type IS
  '通報対象の種別。値は対象テーブル名。現在は dish_media / dish_reviews / dish_review_comments（ユーザー・店舗は対象外）。対象テーブルが可変のため外部キー制約は張らない';

RESET lock_timeout;
