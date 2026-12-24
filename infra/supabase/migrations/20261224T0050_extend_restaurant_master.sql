-- ==============================================================================
-- 20261224T0050_extend_restaurant_master.sql
-- #2194 店舗マスター（既にある表）へ、店が自分で直せるようにするための列を足す
-- ==============================================================================
-- 【設計】
-- - ここだけが «既に動いている表» を変える。列を足すだけで、行の意味・型は変えない。
--   店向けのスキーマに依存しないので、これ 1 本だけを先に出せる。
-- - 店舗向けのスキーマへの外部キーは張らない（店舗マスターから店舗向けへ依存を作らない）。
-- - 店が入れた値の出どころは、どの表でも source = 'owner'。
--
-- 【既存データへの影響】既にある行は書き換わらない。
--   restaurant_hours_exceptions の主キーの組み直しは、まだ 1 行も無い表に対して行う
--
-- 【ロールバック】
--   ALTER TABLE restaurants DROP COLUMN IF EXISTS closed_at, DROP COLUMN IF EXISTS locked_columns;
--   ALTER TABLE restaurant_links DROP COLUMN IF EXISTS hidden_at, DROP COLUMN IF EXISTS checked_at,
--     DROP COLUMN IF EXISTS check_result;
--   ALTER TABLE restaurant_reports DROP COLUMN IF EXISTS store_id, DROP COLUMN IF EXISTS store_answer,
--     DROP COLUMN IF EXISTS store_answered_by, DROP COLUMN IF EXISTS store_answered_at;
--   ALTER TABLE restaurant_hours_exceptions DROP CONSTRAINT IF EXISTS restaurant_hours_exceptions_pkey;
--   ALTER TABLE restaurant_hours_exceptions DROP COLUMN IF EXISTS slot_no;
--   ALTER TABLE restaurant_hours_exceptions ADD PRIMARY KEY (restaurant_id, source, exception_date);
-- ==============================================================================
BEGIN;

-- ------------------------------------------------------------------------------
-- restaurants
-- ------------------------------------------------------------------------------
-- 閉店。行は消さない（投稿と予約の履歴が指しているため）
ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS closed_at timestamptz NULL;
-- 店か運営が決めた列の名前。取り込みはここにある列を上書きしない。
-- この記録が無いと、審査を通した店名・住所が次の取り込みで古い値へ戻る
ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS locked_columns text[] NOT NULL DEFAULT '{}';
COMMENT ON COLUMN restaurants.closed_at IS '閉店した日時。NULL は営業中か不明。閉じた店は検索・予約に出さない';
COMMENT ON COLUMN restaurants.locked_columns IS '店か運営が決めた列の名前（name / address / latitude / longitude など）。取り込みは上書きしない';

-- ------------------------------------------------------------------------------
-- restaurant_links（電話・公式サイト・SNS）
-- ------------------------------------------------------------------------------
ALTER TABLE restaurant_links DROP CONSTRAINT IF EXISTS restaurant_links_kind_check;
ALTER TABLE restaurant_links
  ADD CONSTRAINT restaurant_links_kind_check
  CHECK (kind IN ('phone', 'website', 'instagram', 'x', 'tiktok', 'facebook', 'youtube', 'line', 'other')) NOT VALID;
ALTER TABLE restaurant_links VALIDATE CONSTRAINT restaurant_links_kind_check;
-- 店が «うちの店のものではない» として非表示にした記録。行ごと消すと、次の取り込みで同じ値が戻ってくる
ALTER TABLE restaurant_links ADD COLUMN IF NOT EXISTS hidden_at timestamptz NULL;
-- 公式サイトが生きているか。失効した住所が無関係な業者へ渡ることがあるので、確かめるまで見せない
ALTER TABLE restaurant_links ADD COLUMN IF NOT EXISTS checked_at timestamptz NULL;
ALTER TABLE restaurant_links ADD COLUMN IF NOT EXISTS check_result text NULL;
ALTER TABLE restaurant_links DROP CONSTRAINT IF EXISTS restaurant_links_check_result_check;
ALTER TABLE restaurant_links
  ADD CONSTRAINT restaurant_links_check_result_check
  CHECK ((check_result IS NULL) = (checked_at IS NULL)
    AND (check_result IS NULL OR check_result IN ('alive', 'dead', 'repurposed', 'unreachable'))) NOT VALID;
ALTER TABLE restaurant_links VALIDATE CONSTRAINT restaurant_links_check_result_check;
-- 電話番号から店舗を検索する（店舗の登録時の候補）
CREATE INDEX IF NOT EXISTS idx_restaurant_links_phone ON restaurant_links (value) WHERE kind = 'phone';
COMMENT ON COLUMN restaurant_links.hidden_at IS '店か運営が «出さない» と決めた時刻。NULL の行だけを見せる。取り込みで戻さないため行は残す';
COMMENT ON COLUMN restaurant_links.check_result IS 'alive（店のサイトと確かめた）/ dead（無い）/ repurposed（別の持ち主になった）/ unreachable（確かめられなかった）。NULL は未確認';

-- ------------------------------------------------------------------------------
-- restaurant_hours_exceptions
-- ------------------------------------------------------------------------------
-- 臨時の営業時間を 1 日に複数コマ持てるようにする（昼と夜がある店の «大みそかは短縮»）
ALTER TABLE restaurant_hours_exceptions ADD COLUMN IF NOT EXISTS slot_no smallint NOT NULL DEFAULT 0;
ALTER TABLE restaurant_hours_exceptions DROP CONSTRAINT IF EXISTS restaurant_hours_exceptions_pkey;
ALTER TABLE restaurant_hours_exceptions
  ADD CONSTRAINT restaurant_hours_exceptions_pkey PRIMARY KEY (restaurant_id, source, exception_date, slot_no);
COMMENT ON COLUMN restaurant_hours_exceptions.slot_no IS '同じ日の何コマ目か（0 から）。休業の日は 0 の 1 行だけ';

-- ------------------------------------------------------------------------------
-- restaurant_reports（«この情報が違う»）
-- ------------------------------------------------------------------------------
-- 認証済みの店があれば先に店へ渡す。店の答えは運営の処理（status）と分けて持つ。
-- 店が «違わない» と言っても、運営が見るまで報告は終わらない
ALTER TABLE restaurant_reports ADD COLUMN IF NOT EXISTS store_id uuid NULL;
ALTER TABLE restaurant_reports ADD COLUMN IF NOT EXISTS store_answer text NULL;
ALTER TABLE restaurant_reports ADD COLUMN IF NOT EXISTS store_answered_by uuid NULL;
ALTER TABLE restaurant_reports ADD COLUMN IF NOT EXISTS store_answered_at timestamptz NULL;
ALTER TABLE restaurant_reports DROP CONSTRAINT IF EXISTS restaurant_reports_store_answer_check;
ALTER TABLE restaurant_reports
  ADD CONSTRAINT restaurant_reports_store_answer_check
  CHECK ((store_answer IS NULL) = (store_answered_at IS NULL)
    AND (store_answer IS NULL OR (store_id IS NOT NULL AND store_answer IN ('accepted', 'disputed')))) NOT VALID;
ALTER TABLE restaurant_reports VALIDATE CONSTRAINT restaurant_reports_store_answer_check;
CREATE INDEX IF NOT EXISTS idx_restaurant_reports_store_open
  ON restaurant_reports (store_id, created_at) WHERE store_id IS NOT NULL AND store_answer IS NULL;
COMMENT ON COLUMN restaurant_reports.store_id IS '答えを頼んだ店（business.stores.id）。認証済みの店が無ければ NULL のまま運営が見る';
COMMENT ON COLUMN restaurant_reports.store_answer IS '店の答え。accepted（認めて直した）/ disputed（違わない）。運営の判断は status';

COMMIT;
