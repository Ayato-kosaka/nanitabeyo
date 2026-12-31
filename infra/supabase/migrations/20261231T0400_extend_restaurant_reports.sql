-- ==============================================================================
-- 20261231T0400_extend_restaurant_reports.sql
-- #2375 店舗情報の誤り報告の項目に「メニュー」「コース」を加え、未対応の報告を 1 件に限る索引を作る
-- ==============================================================================
-- 【設計】
-- - 同じ人・同じ店舗・同じ項目の報告は、未対応の間だけ 1 件に限る形へ変える。全期間で 1 件に限ると、対応の後に
--   閉店や時間の変更があっても、同じ人が報告できない。このファイルは、その前半（新しい索引の追加）だけを行う。
-- - 全期間の一意制約（uq_restaurant_reports_reporter_target）は、ここでは削除しない。再報告を受け付けるのは、削除した後である。
--   API は、二重の報告のときに、この制約から作られる型で既存の報告を引く。Prisma は部分索引を取り込まないため、先に削除すると、
--   schema.prisma を取り直した時点で型が無くなり、API をビルドできない。
--   削除は、制約に依存しない API を適用先の環境へデプロイした後に、別の migration で行う（README の規則 3）。
-- - 却下した報告の送り直しを一定の期間断る条件は、日数で決まるため、DB ではなく API に置く。制約の削除より先に入れる。
-- - 20260924T0200 が項目の制約を張り直すため、そちらの定義もそろえてある（README の規則 6 の例外）。
--
-- 【既存データへの影響】なし。
--
-- 【ロールバック】「メニュー」「コース」の報告がある場合は、先にその行を削除する（承認が要る）。
--   二重の報告を防ぐ条件が無くならないように、索引は、全期間の一意制約がある場合だけ削除する。
--   ALTER TABLE restaurant_reports
--     DROP CONSTRAINT IF EXISTS restaurant_reports_field_check,
--     ADD CONSTRAINT restaurant_reports_field_check CHECK (field IN ('name', 'closed', 'opening_hours'));
--   DO $$ BEGIN
--     IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'restaurant_reports'::regclass
--                  AND conname = 'uq_restaurant_reports_reporter_target') THEN
--       DROP INDEX IF EXISTS uq_restaurant_reports_open_target;
--     END IF;
--   END $$;
-- ==============================================================================

-- ロックを待つ時間の上限。理由は 20261231T0000 と同じ。停止した場合は、このファイルをもう一度流す
SET lock_timeout = '2s';

CREATE UNIQUE INDEX IF NOT EXISTS uq_restaurant_reports_open_target
  ON restaurant_reports (reporter_user_id, restaurant_id, field) WHERE status = 'pending';

-- 途中で停止しても制約の無い状態にしないため、置き換えを 1 つの文にまとめる
ALTER TABLE restaurant_reports
  DROP CONSTRAINT IF EXISTS restaurant_reports_field_check,
  ADD CONSTRAINT restaurant_reports_field_check
    CHECK (field IN ('name', 'closed', 'opening_hours', 'menu', 'course')) NOT VALID;
ALTER TABLE restaurant_reports VALIDATE CONSTRAINT restaurant_reports_field_check;

COMMENT ON COLUMN restaurant_reports.field IS
  '何が違うか。name（店名）/ closed（閉店した）/ opening_hours（営業時間）/ menu（メニュー）/ course（コース）。店舗画面に出ていてユーザーが気づける項目だけを入れる';

RESET lock_timeout;
