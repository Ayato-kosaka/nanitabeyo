/**
 * #1976 【設計】CDN のキャッシュを «1 日 1 回だけ» 貫通するためのトークン。
 *
 * ## なぜ日付単位なのか — `Date.now()` は 1 人 1 回ずつ GCS を叩いていた
 *
 * contribution-tasks の 3 画面は CDN の JSON を `?t=${Date.now()}` で取りに行っていた。
 * ミリ秒はページを開くたびに変わるので、**全アクセスがキャッシュを外して原本（GCS）へ到達する**。
 *
 * 本番ログで真因を確定させた（2026-12-21 / 12-14〜12-21 の 8 日窓）:
 *
 * | event | payload の `$.error` | 件数 / 人 |
 * | --- | --- | ---: |
 * | `dish_ranking_summary_load_error` | **`HTTP 429: ` の 1 種類だけ** | 58 / 58 |
 * | `dish_manual_text_supply_data_load_error` | `Failed to fetch candidate JSON` | 46 / 46 |
 *
 * **100% が 429（レート制限）** で、しかも «件数 == ユーザー数» だった。
 * 251 KB の JSON を毎アクセス原本から取り直していれば当然そうなる。
 *
 * 日付（UTC の `YYYY-MM-DD`）にすると、同じ日のアクセスは**同じ URL** になるので
 * CDN に当たり、原本へ行くのは 1 日 1 回（エッジごと）になる。
 *
 * ⚠️ **`Date.now()` へ戻さないこと。** 「キャッシュを避けたい」の正しい解像度は
 * «毎回» ではなく «データが更新される間隔» である。候補 JSON はバッチが日次で作り直すので、
 * 日付単位で足りる。`__tests__/cdnCacheBuster.test.ts` がこの形を固定している。
 */
export const dailyCacheBuster = (now: Date = new Date()): string => now.toISOString().slice(0, 10);
