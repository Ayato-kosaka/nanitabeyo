// api/src/v1/restaurants/restaurant-profile.ts
//
// #2194 店詳細に出す «住所・電話・SNS・地図の中心» を、保存してある行から組み立てる。
// DB にも通信にも触れない純関数。店詳細の口と、検索エンジン向けの店ページ
// （`api/src/share/restaurant-page.*`）が同じものを使う（片方だけに出る電話番号を作らない）。

import {
  RESTAURANT_PROFILE_LINK_KINDS,
  type GetRestaurantProfileResponse,
  type RestaurantProfileLinkKind,
} from '@shared/v1/res';
import { formatPhoneForDisplay } from '../../../../shared/utils/phoneDisplay';

export type RestaurantLinkRow = {
  kind: string;
  value: string;
  source: string;
  fetched_at: Date;
};

export type RestaurantProfileSource = {
  address: string | null;
  latitude: number;
  longitude: number;
  restaurant_links: RestaurantLinkRow[];
  isManagedByStore?: boolean;
  isClosed?: boolean;
};

/**
 * 出所の強さ。店 > 公式サイト > 利用者 > オープンデータ。
 * 表に無い出所（`open_data` / `overture` / `osm` など）は全部いちばん弱い扱いにする。
 */
const LINK_SOURCE_PRIORITY = ['owner', 'official_site', 'user'];

function sourceRank(source: string): number {
  const rank = LINK_SOURCE_PRIORITY.indexOf(source);
  return rank === -1 ? LINK_SOURCE_PRIORITY.length : rank;
}

/** 強い出所 → 新しい取得日 → 値の辞書順（同着でも毎回同じ 1 つを選ぶ） */
function compareLinks(a: RestaurantLinkRow, b: RestaurantLinkRow): number {
  return (
    sourceRank(a.source) - sourceRank(b.source) ||
    b.fetched_at.getTime() - a.fetched_at.getTime() ||
    (a.value < b.value ? -1 : a.value > b.value ? 1 : 0)
  );
}

/**
 * 種類ごとに «このドメインなら出してよい»。
 *
 * 取り込みは URL の文字列に `instagram.com` が含まれるかで種類を付けているので、
 * `https://example.com/?u=instagram.com` も `instagram` として入りうる。
 * 店の公式アカウントとして見せる以上、開く先のホストで確かめ直す。
 */
const LINK_HOSTS: Record<RestaurantProfileLinkKind, readonly string[]> = {
  instagram: ['instagram.com'],
  x: ['x.com', 'twitter.com'],
  tiktok: ['tiktok.com'],
  facebook: ['facebook.com'],
};

/** 出してよい URL なら https に揃えて返す。だめなら null */
export function toSafeProfileUrl(
  kind: RestaurantProfileLinkKind,
  value: string,
): string | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  // `https://instagram.com@example.com/` のような、読む人を欺く書き方と、変則のポートは出さない
  if (url.username || url.password || url.port) return null;

  const host = url.hostname.toLowerCase();
  const isKnownHost = LINK_HOSTS[kind].some(
    (domain) => host === domain || host.endsWith(`.${domain}`),
  );
  // トップページだけの URL は «店のアカウント» ではない
  if (!isKnownHost || url.pathname === '/') return null;

  url.protocol = 'https:';
  return url.toString();
}

export function buildRestaurantProfile(
  source: RestaurantProfileSource,
): GetRestaurantProfileResponse {
  const isClosed = source.isClosed ?? false;
  // 閉店した店舗の電話は、番号が別の契約者へ渡っていることがある。連絡先を出さない
  const links = isClosed ? [] : [...source.restaurant_links].sort(compareLinks);

  // いちばん強い行が «出せない値» だったときに、次の行を捨てない（先に選んでから検査しない）
  const firstUsable = <T>(
    kind: string,
    convert: (value: string) => T | null,
  ): T | null => {
    for (const link of links) {
      if (link.kind !== kind) continue;
      const converted = convert(link.value);
      if (converted !== null) return converted;
    }
    return null;
  };

  return {
    address: source.address?.trim() || null,
    phone: firstUsable('phone', (value) => {
      const e164 = value.trim();
      const display = formatPhoneForDisplay(e164);
      return display === null ? null : { e164, display };
    }),
    links: RESTAURANT_PROFILE_LINK_KINDS.flatMap((kind) => {
      const url = firstUsable(kind, (value) => toSafeProfileUrl(kind, value));
      return url === null ? [] : [{ kind, url }];
    }),
    mapCenter: { lat: source.latitude, lng: source.longitude },
    isManagedByStore: source.isManagedByStore ?? false,
    isClosed,
  };
}
