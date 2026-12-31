-- ==============================================================================
-- 20261231T0600_add_handling_records_to_reports.sql
-- #2387 通報と店舗情報の誤り報告に対応した運営の担当者と、誤り報告に店舗が入力した値を記録する列を加える
-- ==============================================================================
-- 【設計】
-- - resolved_by は 2 つの表に加える。操作の記録（business.audit_logs）は契約した会社ごとに残すため、契約の無い店舗の
--   投稿・コメント・誤り報告への対応は、そこに記録できない。
-- - 確認中（reviewing）にした時点では、resolved_at と同じく resolved_by も NULL のままとする。
-- - resolved_by には外部キーを付けない。担当者を記録するほかの列（business.store_verifications.reviewed_by など）と同じである。
--   参照先の候補のうち、business.operators は、業務用のスキーマが無い DB に存在しない。users の行は、一般向けアプリへの
--   ログインで作られるため、担当者の行があるとは限らない。また、担当者の行を削除した後も、だれが対応したかの記録を残す。
-- - 店舗が入力した値は、運営のメモ（resolution_note）とも、報告者の入力（proposed_value）とも分ける。同じ列に保存すると、
--   運営がメモを書いた時点で消えるか、どちらが入力した値かを区別できなくなる。
-- - 店舗の回答（store_answer）との整合は、制約にしない。store_answer は 20261224T0050 で加える列で、
--   このファイルを先に流す DB には無い。
--
-- 【既存データへの影響】なし。既存の行では、どの列も NULL になる。
--
-- 【ロールバック】記録が失われるため、承認が要る。この 3 つの列を使わない API を、先に適用先の環境へデプロイする。
--   SET lock_timeout = '2s';
--   ALTER TABLE content_reports DROP COLUMN IF EXISTS resolved_by;
--   ALTER TABLE restaurant_reports DROP COLUMN IF EXISTS resolved_by, DROP COLUMN IF EXISTS store_answer_value;
-- ==============================================================================

-- ロックを待つ時間の上限。理由は 20261231T0000 と同じ。停止した場合は、このファイルをもう一度流す
SET lock_timeout = '2s';

ALTER TABLE content_reports ADD COLUMN IF NOT EXISTS resolved_by uuid NULL;

-- 長さの上限は、報告者が入力する proposed_value と同じ。API を経由しない書き込みでも、無制限にしないためである
ALTER TABLE restaurant_reports
  ADD COLUMN IF NOT EXISTS resolved_by uuid NULL,
  ADD COLUMN IF NOT EXISTS store_answer_value text NULL,
  DROP CONSTRAINT IF EXISTS restaurant_reports_store_answer_value_check,
  ADD CONSTRAINT restaurant_reports_store_answer_value_check
    CHECK (store_answer_value IS NULL OR char_length(store_answer_value) <= 500) NOT VALID;
-- 既存の行の確認は、読み書きを止めないロックで行うため、上と分ける
ALTER TABLE restaurant_reports VALIDATE CONSTRAINT restaurant_reports_store_answer_value_check;

COMMENT ON COLUMN content_reports.resolved_by IS
  'actioned / rejected にした運営の担当者の auth uid。通報者には見せない。担当者を記録していない対応では NULL。外部キー制約は張らない';
COMMENT ON COLUMN restaurant_reports.resolved_by IS
  'actioned / rejected にした運営の担当者の auth uid。店舗の回答で完了した報告と、担当者を記録していない対応では NULL。報告者には見せない。外部キー制約は張らない';
COMMENT ON COLUMN restaurant_reports.store_answer_value IS
  '報告に対して店舗が入力した正しい値（店名の報告では店名）。入力が無ければ NULL。外部（GitHub Issue など）へ転記しないこと';

RESET lock_timeout;
