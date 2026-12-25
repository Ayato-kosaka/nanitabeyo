/**
 * #2280 開発環境・手元の API・結合試験で使う、投稿の募集の規則。
 *
 * 【設計】率・金額・日数は `ads.rule_versions` の行だけで決める。画面と処理は値を持たない。
 * 登録済みの版は書き換えない（過去の募集の計算が変わる）。値を変えるときは、版の番号を増やす。
 * 本番の規則は、この値とは別に、決済の開始時に登録する。登録するまで、店舗は募集を作成できない。
 */
export const DEVELOPMENT_ADS_RULE = {
  version: 9003,
  platform_rate_bp: 3000,
  creator_rate_bp: 7000,
  surcharge_bp: 1000,
  weights: { map_open: 1, reservation: 5, visit: 10 },
  cap_per_creator_bp: 5000,
  min_budget_minor: 1000,
  attribution_days: 14,
  hold_days: 14,
  min_payout_minor: 3000,
  payout_day: 15,
  payout_fee_fixed_minor: 495,
  payout_fee_rate_bp: 55,
};
