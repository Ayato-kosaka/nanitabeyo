// api/src/share/restaurant-page.html.ts
//
// #2194 【設計】`/s/restaurants/:id` が返す店ページの HTML。
//
// アプリの店詳細は静的に書き出した 1 枚の HTML を全部の店で使い回すので、JS を実行しない
// 相手（SNS のカード・一部の検索エンジン）には店名すら読めない。ここが店ごとの本文を持つ。
//
// ## 構造化データは «このページに書いてあること» だけ
// 検索エンジンの規約が、画面に無い情報を構造化データへ入れることを禁じている。
// 本文と JSON-LD を同じ `RestaurantPageParams` から作り、片方だけに出る項目を作らない。
//
// ## 自動で遷移するのは共有リンクだけ
// 共有を踏んだ人には中間の画面を見せない（#1194 と同じ）。一方、検索結果から来るページで
// 自動遷移すると «開いた瞬間に別のページへ飛ばすページ» と判定され、索引に載らない。
// どちらになるかは URL（`?l=` の有無）で決まり、相手の種類では変えない。

import {
  toOgLocale,
  type PublicLocale,
} from '@shared/v1/constants/publicLocales';
import type {
  GetRestaurantOpeningHoursResponse,
  GetRestaurantProfileResponse,
} from '@shared/v1/res';
import { escapeHtml, jsStringLiteral } from './share-page.html';
import {
  RESTAURANT_PAGE_LABELS,
  siteNameOf,
  type RestaurantPageLabels,
} from './restaurant-page.labels';

export type RestaurantPageParams = {
  name: string;
  countryCode: string | null;
  profile: GetRestaurantProfileResponse;
  openingHours: GetRestaurantOpeningHoursResponse;
  /** レビューが 1 件も無い店では評価を出さない（#1667） */
  rating: { average: number; count: number } | null;
  /** 店の絵（`<このページ>/og-image`）。絵が無い店は null で、カードにだけ既定の絵を使う */
  imageUrl: string | null;
  fallbackCardImageUrl: string;
  /** このページ自身の、クエリの付かない URL */
  canonicalUrl: string;
  /** アプリ・Web の店詳細 */
  appPageUrl: string;
  locale: PublicLocale;
  /** 共有リンクとして開かれた（店詳細へ自動で送る・検索結果に出さない） */
  isShare: boolean;
  /** 検索結果に出す値打ちのある中身があるか */
  hasSubstance: boolean;
};

const SOCIAL_NAMES: Record<
  GetRestaurantProfileResponse['links'][number]['kind'],
  string
> = {
  instagram: 'Instagram',
  x: 'X',
  tiktok: 'TikTok',
  facebook: 'Facebook',
};

const SCHEMA_DAYS = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];

/** OpenStreetMap のデータを出す画面には、権利者の表示とこのリンクが要る（ODbL） */
const OSM_COPYRIGHT_URL = 'https://www.openstreetmap.org/copyright';

function googleMapsUrl({ lat, lng }: { lat: number; lng: number }): string {
  return `https://www.google.com/maps/search/?api=1&query=${lat}%2C${lng}`;
}

function buildDescription(
  params: RestaurantPageParams,
  labels: RestaurantPageLabels,
): string {
  const { profile, openingHours } = params;
  const available = [
    profile.isClosed ? labels.permanentlyClosed : null,
    openingHours.days.length > 0 && !profile.isClosed ? labels.hours : null,
    profile.phone ? labels.phone : null,
    labels.map,
  ].filter((v): v is string => v !== null);
  return [profile.address, available.join(' / ')].filter(Boolean).join(' — ');
}

function buildStructuredData(params: RestaurantPageParams) {
  const { profile, openingHours, rating } = params;
  return {
    '@context': 'https://schema.org',
    '@type': 'Restaurant',
    '@id': params.canonicalUrl,
    name: params.name,
    url: params.canonicalUrl,
    ...(params.imageUrl ? { image: params.imageUrl } : {}),
    ...(profile.address
      ? {
          address: {
            '@type': 'PostalAddress',
            // 住所は 1 行でしか持っていない。都道府県などへ推測で割らない
            streetAddress: profile.address,
            ...(params.countryCode
              ? { addressCountry: params.countryCode }
              : {}),
          },
        }
      : {}),
    geo: {
      '@type': 'GeoCoordinates',
      latitude: profile.mapCenter.lat,
      longitude: profile.mapCenter.lng,
    },
    hasMap: googleMapsUrl(profile.mapCenter),
    ...(profile.phone ? { telephone: profile.phone.e164 } : {}),
    ...(openingHours.days.length > 0 && !profile.isClosed
      ? {
          openingHoursSpecification: openingHours.days.flatMap((day) =>
            day.spans.map((span) => ({
              '@type': 'OpeningHoursSpecification',
              dayOfWeek: SCHEMA_DAYS[day.dayOfWeek],
              opens: span.opensAt,
              // 日またぎは «閉店が開店より前» と書く決まり（翌日の印は付けない）
              closes: span.closesAt,
            })),
          ),
        }
      : {}),
    ...(profile.links.length > 0
      ? { sameAs: profile.links.map((link) => link.url) }
      : {}),
    ...(rating
      ? {
          aggregateRating: {
            '@type': 'AggregateRating',
            ratingValue: rating.average,
            reviewCount: rating.count,
          },
        }
      : {}),
  };
}

/**
 * JSON-LD を `<script>` の中へ入れる形にする。
 *
 * script の中身は実体参照が復号されないので `escapeHtml` は使えない。店名に `</script>` が
 * 含まれていてもタグを閉じられないように、`<` だけを JSON の書き方で逃がす。
 */
function jsonLd(data: unknown): string {
  return JSON.stringify(data).replace(/</g, '\\u003C');
}

function renderOpeningHours(
  params: RestaurantPageParams,
  labels: RestaurantPageLabels,
): string {
  const { days, sources } = params.openingHours;
  if (days.length === 0 || params.profile.isClosed) return '';

  const weekday = new Intl.DateTimeFormat(params.locale, {
    weekday: 'short',
    timeZone: 'UTC',
  });
  // 日曜始まり（アプリの店詳細と同じ並び）。1970-01-04 が日曜
  const rows = days.map(({ dayOfWeek, spans: daySpans }) => {
    const spans = daySpans.map(
      (span) =>
        `${span.opensAt}–${span.crossesMidnight ? `${labels.nextDay} ` : ''}${span.closesAt}`,
    );
    const dayName = weekday.format(new Date(Date.UTC(1970, 0, 4 + dayOfWeek)));
    return `<tr><th scope="row">${escapeHtml(dayName)}</th><td>${escapeHtml(
      spans.length > 0 ? spans.join(', ') : labels.closed,
    )}</td></tr>`;
  });
  const attribution = sources.includes('osm')
    ? `<p class="note"><a href="${OSM_COPYRIGHT_URL}" rel="noopener">© OpenStreetMap contributors</a></p>`
    : '';
  return `<section><h2>${escapeHtml(labels.hours)}</h2><table><tbody>${rows.join('')}</tbody></table>${attribution}</section>`;
}

export function renderRestaurantPage(params: RestaurantPageParams): string {
  const { profile, rating, locale } = params;
  const labels = RESTAURANT_PAGE_LABELS[locale];
  const siteName = siteNameOf(locale);

  const name = escapeHtml(params.name);
  const title = escapeHtml(`${params.name} | ${siteName}`);
  const description = escapeHtml(buildDescription(params, labels));
  const canonicalUrl = escapeHtml(params.canonicalUrl);
  const appPageUrl = escapeHtml(params.appPageUrl);
  const cardImageUrl = escapeHtml(
    params.imageUrl ?? params.fallbackCardImageUrl,
  );
  const isIndexable =
    !params.isShare && params.hasSubstance && !profile.isClosed;

  const body = [
    params.imageUrl
      ? `<img class="cover" src="${escapeHtml(params.imageUrl)}" alt="${name}">`
      : '',
    `<h1>${name}</h1>`,
    profile.isClosed
      ? `<p class="closed">${escapeHtml(labels.permanentlyClosed)}</p>`
      : '',
    rating
      ? `<p class="rating">★ ${rating.average.toFixed(1)}<span>${escapeHtml(labels.reviews(rating.count))}</span></p>`
      : '',
    renderOpeningHours(params, labels),
    `<section><h2>${escapeHtml(labels.address)}</h2>${
      profile.address ? `<p>${escapeHtml(profile.address)}</p>` : ''
    }<p><a href="${escapeHtml(googleMapsUrl(profile.mapCenter))}" rel="noopener">${escapeHtml(labels.map)}</a></p></section>`,
    profile.phone
      ? `<section><h2>${escapeHtml(labels.phone)}</h2><p><a href="tel:${escapeHtml(profile.phone.e164)}" dir="ltr">${escapeHtml(profile.phone.display)}</a></p></section>`
      : '',
    profile.links.length > 0
      ? `<section><h2>${escapeHtml(labels.social)}</h2><ul>${profile.links
          .map(
            (link) =>
              `<li><a href="${escapeHtml(link.url)}" rel="noopener nofollow">${SOCIAL_NAMES[link.kind]}</a></li>`,
          )
          .join('')}</ul></section>`
      : '',
  ].join('\n');

  return `<!doctype html>
<html lang="${locale}" dir="${locale === 'ar-SA' ? 'rtl' : 'ltr'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${description}">
<link rel="canonical" href="${canonicalUrl}">
<meta name="robots" content="${isIndexable ? 'index,follow,max-image-preview:large' : 'noindex,follow'}">

<meta property="og:type" content="restaurant.restaurant">
<meta property="og:site_name" content="${escapeHtml(siteName)}">
<meta property="og:title" content="${name}">
<meta property="og:description" content="${description}">
<meta property="og:image" content="${cardImageUrl}">
<meta property="og:url" content="${canonicalUrl}">
<meta property="og:locale" content="${toOgLocale(locale)}">

<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${name}">
<meta name="twitter:description" content="${description}">
<meta name="twitter:image" content="${cardImageUrl}">

<script type="application/ld+json">${jsonLd(buildStructuredData(params))}</script>

<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1a1a1a;--sub:#6b7280;--line:#e5e7eb}
@media (prefers-color-scheme:dark){:root{--bg:#141313;--fg:#f5f5f5;--sub:#a3a3a3;--line:#333}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font-family:system-ui,-apple-system,"Segoe UI",sans-serif;font-size:14px;line-height:1.6}
main{max-width:640px;margin:0 auto;padding:0 16px 104px}
.cover{display:block;width:calc(100% + 32px);margin:0 -16px;aspect-ratio:4/3;object-fit:cover}
h1{font-size:20px;line-height:1.4;margin:16px 0 4px;overflow-wrap:anywhere}
h2{font-size:15px;margin:0 0 8px}
.closed{font-weight:700;margin:0 0 16px}
section{padding:16px 0;border-top:1px solid var(--line)}
p{margin:0 0 4px;overflow-wrap:anywhere}
a{color:inherit}
.rating{font-weight:700;margin-bottom:12px}
.rating span{font-weight:400;color:var(--sub);margin-inline-start:8px}
table{border-collapse:collapse}
th,td{text-align:start;vertical-align:top;padding:2px 0;font-weight:400}
th{color:var(--sub);padding-inline-end:24px;white-space:nowrap}
.note{font-size:12px;color:var(--sub);margin-top:8px}
ul{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:16px}
.cta{position:fixed;inset:auto 0 0;background:var(--bg);border-top:1px solid var(--line);padding:12px 16px calc(12px + env(safe-area-inset-bottom))}
.cta a{display:block;max-width:608px;margin:0 auto;padding:12px 16px;border-radius:12px;background:#f05537;color:#fff;font-size:16px;font-weight:700;text-align:center;text-decoration:none}
</style>
</head>
<body>
<main>
${body}
</main>
<div class="cta"><a href="${appPageUrl}">${escapeHtml(labels.open)}</a></div>
${
  params.isShare
    ? `<script>try{window.location.replace(${jsStringLiteral(params.appPageUrl)})}catch(e){}</script>`
    : ''
}
</body>
</html>
`;
}
