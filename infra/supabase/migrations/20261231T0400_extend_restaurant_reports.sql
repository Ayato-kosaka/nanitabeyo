-- ==============================================================================
-- 20261231T0400_extend_restaurant_reports.sql
-- #2375 店舗情報の誤り報告の項目に「メニュー」「コース」を加え、対応の後の再報告を受け付ける
-- ==============================================================================
-- 【設計】
-- - 同じ人・同じ店舗・同じ項目の報告は、未対応の間だけ 1 件に限る。
--   全期間で 1 件に限ると、対応の後に閉店や時間の変更があっても、同じ人が報告できない。
-- - 却下した報告の送り直しを一定の期間断る条件は、日数で決まるため、DB ではなく API に置く。
-- - 20260924T0200 が項目の制約を張り直すため、そちらの定義もそろえてある（README の規則 6 の例外）。
--
-- 【既存データへの影響】なし。
--
-- 【ロールバック】「メニュー」「コース」の報告がある場合は、先にその行を削除する（承認が要る）。
--   同じ人の再報告がある場合、元の一意制約は作れない。部分索引を残す。
--   ALTER TABLE restaurant_reports DROP CONSTRAINT IF EXISTS restaurant_reports_field_check;
--   ALTER TABLE restaurant_reports ADD CONSTRAINT restaurant_reports_field_check
--     CHECK (field IN ('name', 'closed', 'opening_hours'));
--   ALTER TABLE restaurant_reports ADD CONSTRAINT uq_restaurant_reports_reporter_target
--     UNIQUE (reporter_user_id, restaurant_id, field);
--   DROP INDEX IF EXISTS uq_restaurant_reports_open_target;
-- ==============================================================================

-- 二重の報告を防ぐ条件が無い時間を作らないため、新しい索引を先に作る
CREATE UNIQUE INDEX IF NOT EXISTS uq_restaurant_reports_open_target
  ON restaurant_reports (reporter_user_id, restaurant_id, field) WHERE status = 'pending';
ALTER TABLE restaurant_reports DROP CONSTRAINT IF EXISTS uq_restaurant_reports_reporter_target;

ALTER TABLE restaurant_reports DROP CONSTRAINT IF EXISTS restaurant_reports_field_check;
ALTER TABLE restaurant_reports ADD CONSTRAINT restaurant_reports_field_check
  CHECK (field IN ('name', 'closed', 'opening_hours', 'menu', 'course')) NOT VALID;
ALTER TABLE restaurant_reports VALIDATE CONSTRAINT restaurant_reports_field_check;

COMMENT ON COLUMN restaurant_reports.field IS
  '何が違うか。name（店名）/ closed（閉店した）/ opening_hours（営業時間）/ menu（メニュー）/ course（コース）。店舗画面に出ていてユーザーが気づける項目だけを入れる';
