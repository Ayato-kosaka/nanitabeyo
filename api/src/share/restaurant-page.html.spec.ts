// api/src/share/restaurant-page.html.spec.ts
//
// #2194 店ページの HTML。«構造化データに、画面に無い情報を入れない» と
// «検索結果向けは自動で飛ばさない» を固定する。

import { PUBLIC_LOCALES } from '@shared/v1/constants/publicLocales';
import {
  renderRestaurantPage,
  type RestaurantPageParams,
} from './restaurant-page.html';

const FULL: RestaurantPageParams = {
  name: '麺屋 はる',
  countryCode: 'JP',
  profile: {
    address: '東京都渋谷区道玄坂1-2-3',
    phone: { e164: '+81300001234', display: '03-0000-1234' },
    links: [{ kind: 'instagram', url: 'https://www.instagram.com/shop' }],
    mapCenter: { lat: 35.6581, lng: 139.6975 },
    isManagedByStore: false,
    isClosed: false,
  },
  openingHours: {
    days: [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
      dayOfWeek,
      spans:
        dayOfWeek === 0
          ? []
          : dayOfWeek === 5
            ? [{ opensAt: '18:00', closesAt: '02:00', crossesMidnight: true }]
            : [{ opensAt: '11:00', closesAt: '14:00', crossesMidnight: false }],
    })),
    sources: ['osm'],
    fetchedAt: '2026-09-06T00:00:00.000Z',
  },
  rating: { average: 4.3, count: 12 },
  imageUrl: 'https://app.nanitabeyo.net/s/restaurants/x/og-image',
  fallbackCardImageUrl: 'https://app.nanitabeyo.net/og/ja-JP.jpg',
  canonicalUrl: 'https://app.nanitabeyo.net/s/restaurants/x',
  appPageUrl: 'https://app.nanitabeyo.net/ja-JP/restaurant/x',
  locale: 'ja-JP',
  isShare: false,
  hasSubstance: true,
};

const EMPTY: RestaurantPageParams = {
  ...FULL,
  profile: {
    address: null,
    phone: null,
    links: [],
    mapCenter: { lat: 35.6581, lng: 139.6975 },
    isManagedByStore: false,
    isClosed: false,
  },
  openingHours: { days: [], sources: [], fetchedAt: null },
  rating: null,
  imageUrl: null,
  hasSubstance: false,
};

const structuredData = (html: string): Record<string, any> =>
  JSON.parse(
    /<script type="application\/ld\+json">(.*?)<\/script>/s.exec(html)![1],
  );
/** 人が読む部分だけ（head・script・タグを落とす） */
const visibleText = (html: string): string =>
  html
    .slice(html.indexOf('<body>'))
    .replace(/<script[\s\S]*?<\/script>/g, '')
    .replace(/<[^>]+>/g, '\n');

describe('#2194 店ページの HTML', () => {
  it('構造化データに、営業時間・電話・住所・SNS・評価を入れる', () => {
    const data = structuredData(renderRestaurantPage(FULL));

    expect(data).toMatchObject({
      '@type': 'Restaurant',
      name: '麺屋 はる',
      telephone: '+81300001234',
      address: {
        streetAddress: '東京都渋谷区道玄坂1-2-3',
        addressCountry: 'JP',
      },
      geo: { latitude: 35.6581, longitude: 139.6975 },
      sameAs: ['https://www.instagram.com/shop'],
      aggregateRating: { ratingValue: 4.3, reviewCount: 12 },
    });
    // 定休の日曜は書かない（書くと «0 時間営業» か «24 時間営業» と読まれる）
    expect(data.openingHoursSpecification.map((s: any) => s.dayOfWeek)).toEqual(
      ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
    );
    expect(data.openingHoursSpecification[4]).toMatchObject({
      dayOfWeek: 'Friday',
      opens: '18:00',
      closes: '02:00',
    });
  });

  it('構造化データの中身は、すべて画面にも書いてある', () => {
    const html = renderRestaurantPage(FULL);
    const text = visibleText(html);

    for (const shown of [
      '麺屋 はる',
      '東京都渋谷区道玄坂1-2-3',
      '03-0000-1234',
      '11:00–14:00',
      '18:00–翌 02:00',
      '定休',
      '4.3',
      'レビュー 12件',
      'Instagram',
      '地図で見る',
    ]) {
      expect(text).toContain(shown);
    }
  });

  it('情報が無い店では、項目ごと出さない（構造化データにも入れない）', () => {
    const html = renderRestaurantPage(EMPTY);
    const data = structuredData(html);

    for (const key of [
      'telephone',
      'address',
      'openingHoursSpecification',
      'sameAs',
      'aggregateRating',
      'image',
    ]) {
      expect(data).not.toHaveProperty(key);
    }
    expect(html).not.toContain('<img');
    expect(visibleText(html)).not.toMatch(/営業時間|電話|レビュー/);
    // カードだけは既定の絵で出す（絵の無いカードは目立たない）
    expect(html).toContain(
      '<meta property="og:image" content="https://app.nanitabeyo.net/og/ja-JP.jpg">',
    );
  });

  it('検索結果向けのページは索引に載せ、別のページへ飛ばさない', () => {
    const html = renderRestaurantPage(FULL);

    expect(html).toContain('content="index,follow');
    expect(html).not.toContain('location.replace');
  });

  it('住所と地図しか無い店は検索結果へ出さない', () => {
    expect(renderRestaurantPage(EMPTY)).toContain('content="noindex,follow"');
  });

  it('共有リンクは索引に載せず、店詳細へ送る。正規の URL は同じものを指す', () => {
    const html = renderRestaurantPage({ ...FULL, isShare: true });

    expect(html).toContain('content="noindex,follow"');
    expect(html).toContain(
      'location.replace("https://app.nanitabeyo.net/ja-JP/restaurant/x")',
    );
    expect(html).toContain(
      '<link rel="canonical" href="https://app.nanitabeyo.net/s/restaurants/x">',
    );
  });

  it('OpenStreetMap の営業時間には、権利者の表示とリンクを添える', () => {
    expect(renderRestaurantPage(FULL)).toContain(
      '<a href="https://www.openstreetmap.org/copyright" rel="noopener">© OpenStreetMap contributors</a>',
    );
    expect(
      renderRestaurantPage({
        ...FULL,
        openingHours: { ...FULL.openingHours, sources: ['owner'] },
      }),
    ).not.toContain('openstreetmap');
  });

  it('店名に HTML が入っていても、タグとして効かない', () => {
    const name = `"><script>alert(1)</script></script><img src=x onerror=alert(2)>`;
    const html = renderRestaurantPage({ ...FULL, name });

    expect(html).not.toContain('<script>alert(1)');
    expect(html).not.toContain('<img src=x');
    expect(structuredData(html).name).toBe(name);
  });

  it.each(PUBLIC_LOCALES)('%s で文言が欠けない', (locale) => {
    const html = renderRestaurantPage({ ...FULL, locale, isShare: true });

    expect(html).not.toMatch(/undefined|null/);
    expect(html).toContain(
      `<html lang="${locale}" dir="${locale === 'ar-SA' ? 'rtl' : 'ltr'}">`,
    );
  });

  it('閉店した店舗は、閉店と書き、営業時間を出さず、検索結果にも出さない', () => {
    const html = renderRestaurantPage({
      ...FULL,
      profile: { ...FULL.profile, phone: null, links: [], isClosed: true },
    });
    expect(html).toContain('閉店しました');
    expect(html).toContain('content="noindex,follow"');
    expect(html).not.toContain('openingHoursSpecification');
    expect(html).not.toContain('<table>');
  });
});
