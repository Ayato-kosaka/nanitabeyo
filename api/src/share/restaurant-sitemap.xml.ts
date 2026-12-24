// api/src/share/restaurant-sitemap.xml.ts
//
// #2194 店ページ（`/s/restaurants/:id`）のサイトマップ。アプリの中からしか辿れない
// ページなので、これが無いと検索エンジンは店ページの存在を知らない。

import { escapeHtml } from './share-page.html';

/** サイトマップ 1 ファイルに載せられる URL の上限（規格） */
export const SITEMAP_MAX_URLS = 50_000;

export function renderRestaurantSitemap(
  entries: { url: string; lastModified: Date }[],
): string {
  const urls = entries
    .slice(0, SITEMAP_MAX_URLS)
    .map(
      (entry) =>
        `<url><loc>${escapeHtml(entry.url)}</loc><lastmod>${entry.lastModified.toISOString().slice(0, 10)}</lastmod></url>`,
    );
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>
`;
}
