// api/src/v1/restaurants/restaurant-profile.spec.ts
//
// #2194 店詳細に出す電話・SNS の «選び方» と «出してよい URL» を固定する。

import {
  buildRestaurantProfile,
  toSafeProfileUrl,
  type RestaurantLinkRow,
} from './restaurant-profile';

const link = (overrides: Partial<RestaurantLinkRow>): RestaurantLinkRow => ({
  kind: 'phone',
  value: '+81300001234',
  source: 'open_data',
  fetched_at: new Date('2026-09-01T00:00:00Z'),
  ...overrides,
});

const build = (restaurant_links: RestaurantLinkRow[]) =>
  buildRestaurantProfile({
    address: '東京都渋谷区道玄坂1-2-3',
    latitude: 35.6581,
    longitude: 139.6975,
    restaurant_links,
  });

describe('buildRestaurantProfile (#2194)', () => {
  it('何も無い店では、項目を null / 空で返す（画面は欄ごと出さない）', () => {
    expect(
      buildRestaurantProfile({
        address: '  ',
        latitude: 35,
        longitude: 139,
        restaurant_links: [],
      }),
    ).toEqual({
      address: null,
      phone: null,
      links: [],
      mapCenter: { lat: 35, lng: 139 },
      isManagedByStore: false,
      isClosed: false,
    });
  });

  it('閉店した店舗は、電話も SNS も返さない（番号が別の契約者へ渡っていることがある）', () => {
    expect(
      buildRestaurantProfile({
        address: null,
        latitude: 35,
        longitude: 139,
        restaurant_links: [link({})],
        isClosed: true,
      }),
    ).toMatchObject({ isClosed: true, phone: null, links: [] });
  });

  it('電話は表示用に区切って返す', () => {
    expect(build([link({})]).phone).toEqual({
      e164: '+81300001234',
      display: '03-0000-1234',
    });
  });

  it('同じ種類が複数あれば 店 > 公式サイト > 利用者 > オープンデータ で 1 つ選ぶ', () => {
    // 新しさは出所の強さに勝てない（取り込みのたびに店の値が負けないように）
    const rows = [
      link({
        value: '+81300000004',
        source: 'open_data',
        fetched_at: new Date('2026-12-01T00:00:00Z'),
      }),
      link({ value: '+81300000003', source: 'user' }),
      link({ value: '+81300000002', source: 'official_site' }),
      link({ value: '+81300000001', source: 'owner' }),
    ];
    const chosen = [3, 2, 1, 0].map((count) =>
      build(rows.slice(0, count + 1)).phone?.e164.slice(-1),
    );
    expect(chosen).toEqual(['1', '2', '3', '4']);
  });

  it('同じ出所なら新しい方を選ぶ（電話が変わった店で古い番号を出さない）', () => {
    const rows = [
      link({ value: '+81300000001', fetched_at: new Date('2026-08-01') }),
      link({ value: '+81300000002', fetched_at: new Date('2026-11-01') }),
    ];
    expect(build(rows).phone?.e164).toBe('+81300000002');
    expect(build([...rows].reverse()).phone?.e164).toBe('+81300000002');
  });

  it('強い出所の値が出せないものなら、次に強い値を出す', () => {
    expect(
      build([
        link({ value: 'お問い合わせください', source: 'owner' }),
        link({ value: '+81300000002' }),
      ]).phone?.e164,
    ).toBe('+81300000002');
  });

  it('SNS は種類ごとに 1 つ、決まった順で返す。公式サイトは返さない', () => {
    const { links } = build([
      link({ kind: 'facebook', value: 'https://www.facebook.com/shop' }),
      link({ kind: 'website', value: 'https://shop.example.jp/' }),
      link({ kind: 'instagram', value: 'http://instagram.com/shop' }),
      link({ kind: 'other', value: 'https://line.me/shop' }),
      link({ kind: 'x', value: 'https://twitter.com/shop' }),
    ]);
    expect(links).toEqual([
      { kind: 'instagram', url: 'https://instagram.com/shop' },
      { kind: 'x', url: 'https://twitter.com/shop' },
      { kind: 'facebook', url: 'https://www.facebook.com/shop' },
    ]);
  });
});

describe('toSafeProfileUrl (#2194)', () => {
  it.each([
    ['別のホスト', 'https://example.com/?u=instagram.com'],
    ['似せたホスト', 'https://instagram.com.example.com/shop'],
    ['後ろに付けたホスト', 'https://notinstagram.com/shop'],
    ['ログイン情報つき', 'https://instagram.com@example.com/shop'],
    ['ログイン情報つき（正しいホスト）', 'https://a:b@instagram.com/shop'],
    ['http(s) 以外', 'javascript:alert(1)//instagram.com/shop'],
    ['変則のポート', 'https://instagram.com:8443/shop'],
    ['トップページだけ', 'https://www.instagram.com/'],
    ['スキームなし', 'instagram.com/shop'],
  ])('%s は出さない', (_label, value) => {
    expect(toSafeProfileUrl('instagram', value)).toBeNull();
  });

  it('種類と違うドメインは出さない', () => {
    expect(toSafeProfileUrl('x', 'https://instagram.com/shop')).toBeNull();
  });
});
