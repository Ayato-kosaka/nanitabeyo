import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const V1 = join(__dirname, '../..');
/** 店舗と運営の画面だけが使う API。一般向けの検索・おすすめ・一覧は、これ以外のすべて */
const OUTSIDE = new Set(['business', 'admin', 'partner']);
const TABLES =
  'campaigns|campaign_posts|rule_versions|disclosures|outcome_events|daily_metrics|daily_store_metrics|settlements|reward_ledger|creator_accounts|payout_batches|payout_items|coupons|coupon_redemptions';
/** 生 SQL（ads.xxx）と、Prisma（tx.campaigns.findMany など）の両方 */
const READS_ADS = new RegExp(
  `\\bads\\.(?:${TABLES})\\b|\\.(?:${TABLES})\\.(?:find|count|aggregate|groupBy)`,
);

const listFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      return directory === V1 && OUTSIDE.has(entry.name) ? [] : listFiles(path);
    }
    return /(?<!\.spec)\.ts$/.test(entry.name) ? [path] : [];
  });

/**
 * #2197 広告とクーポンは、検索とおすすめの順位に影響しない（店舗にも利用者にも、そう約束している）。
 * 一般向けの API が広告の表を読み始めたら、並び順に使われる前にここで止める。
 */
describe('一般向けの検索とおすすめ', () => {
  it('検査の対象に、検索と店舗の API が入っている', () => {
    const names = listFiles(V1).map((path) => relative(V1, path));
    expect(names).toEqual(
      expect.arrayContaining([
        'dish-media/dish-media.repository.ts',
        'restaurants/restaurants.repository.ts',
      ]),
    );
  });

  it('広告とクーポンの表を読まない', () => {
    const found = listFiles(V1)
      .filter((path) => READS_ADS.test(readFileSync(path, 'utf8')))
      .map((path) => relative(V1, path));
    expect(found).toEqual([]);
  });
});
