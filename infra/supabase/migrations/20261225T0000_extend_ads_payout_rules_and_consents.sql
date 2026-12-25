-- ==============================================================================
-- #2280 振込の条件（振込日・手数料）と、募集の提出時の同意の記録を追加する
--
-- 【設計】
-- - 率・金額・日付は、これまでどおり ads.rule_versions の行だけに置く。画面とコードは値を持たない。
-- - 手数料は投稿者の負担で、銀行へ入金する額に対する率と、固定額の合計で見積もる。
--
-- 【既存データへの影響】既存の規則の行は «手数料 0・振込日 15 日»、既存の募集の行は «同意の記録なし» になる。
--
-- 【ロールバック】
--   ALTER TABLE ads.campaigns DROP COLUMN IF EXISTS terms_version, DROP COLUMN IF EXISTS terms_agreed_by,
--     DROP COLUMN IF EXISTS terms_agreed_at;
--   ALTER TABLE ads.rule_versions DROP COLUMN IF EXISTS payout_day, DROP COLUMN IF EXISTS payout_fee_fixed_minor,
--     DROP COLUMN IF EXISTS payout_fee_rate_bp;
-- ==============================================================================
ALTER TABLE ads.rule_versions
  -- 締めた月の翌月の、何日に振り込むか
  ADD COLUMN IF NOT EXISTS payout_day             integer NOT NULL DEFAULT 15,
  -- 投稿者 1 人への 1 回の振込にかかる費用の見積もり（税込）
  ADD COLUMN IF NOT EXISTS payout_fee_fixed_minor bigint NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payout_fee_rate_bp     integer NOT NULL DEFAULT 0;
ALTER TABLE ads.rule_versions
  DROP CONSTRAINT IF EXISTS ads_rule_versions_payout_check,
  -- 28 日を超える日は、無い月がある
  ADD CONSTRAINT ads_rule_versions_payout_check CHECK (payout_day BETWEEN 1 AND 28
    AND payout_fee_fixed_minor >= 0 AND payout_fee_rate_bp BETWEEN 0 AND 10000);

-- 審査へ提出したときに店舗が同意した «広告の表示と依頼の条件» の版。提出し直すと、その時点の記録に置き換わる
ALTER TABLE ads.campaigns
  ADD COLUMN IF NOT EXISTS terms_version   text NULL,
  ADD COLUMN IF NOT EXISTS terms_agreed_by uuid NULL,
  ADD COLUMN IF NOT EXISTS terms_agreed_at timestamptz NULL;
ALTER TABLE ads.campaigns
  DROP CONSTRAINT IF EXISTS ads_campaigns_terms_check,
  ADD CONSTRAINT ads_campaigns_terms_check
    CHECK (num_nonnulls(terms_version, terms_agreed_by, terms_agreed_at) IN (0, 3));
