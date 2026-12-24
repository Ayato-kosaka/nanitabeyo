// api/src/share/restaurant-page.controller.ts
//
// #2194 【設計】店ページの SSR。`app.nanitabeyo.net/s/restaurants/:id` から
// Firebase Hosting の rewrite（`/s/**`）でここへ来る。HTML で返す理由と、検索結果向け /
// 共有向けの違いは `restaurant-page.html.ts`、固定の URL にした理由は
// `shared/api/v1/constants/shareLinks.ts` にある。

import {
  Controller,
  Get,
  Header,
  HttpStatus,
  NotFoundException,
  Param,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { ApiExcludeController } from '@nestjs/swagger';

import { SkipResponseWrap } from '../core/interceptors/response-wrap.interceptor';
import { AppLoggerService } from '../core/logger/logger.service';
import { StorageService } from '../core/storage/storage.service';
import { env } from '../core/config/env';
import { RestaurantsService } from '../v1/restaurants/restaurants.service';
import {
  DEFAULT_PUBLIC_LOCALE,
  resolvePublicLocale,
} from '@shared/v1/constants/publicLocales';
import {
  RESTAURANT_SHARE_LOCALE_PARAM,
  RESTAURANT_SHARE_PATH_SEGMENT,
  SHARE_LINK_PATH_PREFIX,
  buildRestaurantSharePath,
  isRestaurantIdShape,
} from '@shared/v1/constants/shareLinks';
import { renderRestaurantPage } from './restaurant-page.html';
import {
  SITEMAP_MAX_URLS,
  renderRestaurantSitemap,
} from './restaurant-sitemap.xml';
import { toDirectImageUrl } from './share-image';

/** クローラは 302 を追った直後に取りに来るので短くてよい（`share.controller.ts` と同じ） */
const OG_IMAGE_SIGNED_URL_TTL_SECONDS = 60 * 10;

@ApiExcludeController()
@Controller(`${SHARE_LINK_PATH_PREFIX}/${RESTAURANT_SHARE_PATH_SEGMENT}`)
export class RestaurantPageController {
  constructor(
    private readonly restaurants: RestaurantsService,
    private readonly storage: StorageService,
    private readonly logger: AppLoggerService,
  ) {}

  /* ------------------------------------------------------------------ */
  /*                 GET /s/restaurants/sitemap.xml                     */
  /* ------------------------------------------------------------------ */
  /** ⚠️ `:restaurantId` より先に宣言すること（後ろだと店の ID として読まれて 404 になる） */
  @Get('sitemap.xml')
  @SkipResponseWrap()
  @Header('Content-Type', 'application/xml; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=3600, s-maxage=86400')
  async getSitemap(): Promise<string> {
    const entries =
      await this.restaurants.listRestaurantsForSitemap(SITEMAP_MAX_URLS);
    return renderRestaurantSitemap(
      entries.map((entry) => ({
        url: `${webBase()}${buildRestaurantSharePath(entry.id)}`,
        lastModified: entry.lastPostedAt,
      })),
    );
  }

  /* ------------------------------------------------------------------ */
  /*                 GET /s/restaurants/:restaurantId                   */
  /* ------------------------------------------------------------------ */
  @Get(':restaurantId')
  @SkipResponseWrap()
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header(
    'Cache-Control',
    'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400',
  )
  async getRestaurantPage(
    @Param('restaurantId') restaurantId: string,
    @Query(RESTAURANT_SHARE_LOCALE_PARAM) shareLocale?: unknown,
  ): Promise<string> {
    assertRestaurantId(restaurantId);

    const { restaurant, meta } =
      await this.restaurants.getRestaurantById(restaurantId);
    const [profile, openingHours, cover] = await Promise.all([
      this.restaurants.getRestaurantProfile(restaurantId),
      this.restaurants.getRestaurantOpeningHours(restaurantId),
      this.restaurants.getRestaurantCoverImage(restaurantId),
    ]);

    const isShare = typeof shareLocale === 'string' && shareLocale !== '';
    const locale = isShare
      ? resolvePublicLocale(shareLocale)
      : DEFAULT_PUBLIC_LOCALE;
    const canonicalUrl = `${webBase()}${buildRestaurantSharePath(restaurantId)}`;

    return renderRestaurantPage({
      name: restaurant.name,
      countryCode: restaurant.country_code,
      profile,
      openingHours,
      rating:
        meta.reviewCount > 0
          ? { average: meta.averageRating, count: meta.reviewCount }
          : null,
      imageUrl: cover ? `${canonicalUrl}/og-image` : null,
      fallbackCardImageUrl: `${webBase()}/og/${locale}.jpg`,
      canonicalUrl,
      appPageUrl: `${webBase()}/${locale}/restaurant/${restaurantId}`,
      locale,
      isShare,
      // 住所と地図しか無い店は 60 万件あり、並べても地図の写しにしかならない。
      // 投稿・レビュー・営業時間のどれかがある店だけを検索結果へ出す
      hasSubstance:
        cover?.isFromPost === true ||
        meta.reviewCount > 0 ||
        openingHours.days.length > 0,
    });
  }

  /* ------------------------------------------------------------------ */
  /*             GET /s/restaurants/:restaurantId/og-image              */
  /* ------------------------------------------------------------------ */
  /** 画像の実体は署名つき URL で失効するので、ページには変わらないこの URL を書く（302） */
  @Get(':restaurantId/og-image')
  @SkipResponseWrap()
  async getCoverImage(
    @Param('restaurantId') restaurantId: string,
    @Res() res: Response,
  ): Promise<void> {
    assertRestaurantId(restaurantId);

    const cover = await this.restaurants.getRestaurantCoverImage(restaurantId);
    if (!cover) throw new NotFoundException('restaurant image not found');

    res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60');
    res.redirect(
      HttpStatus.FOUND,
      await this.resolveImageUrl(restaurantId, cover.path),
    );
  }

  private async resolveImageUrl(
    restaurantId: string,
    path: string,
  ): Promise<string> {
    const direct = toDirectImageUrl(path);
    if (direct) return direct;

    try {
      return await this.storage.generateSignedUrl(
        path,
        OG_IMAGE_SIGNED_URL_TTL_SECONDS,
      );
    } catch (error) {
      this.logger.error('RestaurantPageImageSignFailed', 'getCoverImage', {
        restaurantId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      return `${webBase()}/og/${DEFAULT_PUBLIC_LOCALE}.jpg`;
    }
  }
}

/** UUID 列へ入りえない文字列を落とす（Postgres の型エラーを 500 にしない） */
function assertRestaurantId(value: string): void {
  if (!isRestaurantIdShape(value)) {
    throw new NotFoundException('restaurant not found');
  }
}

/** 末尾スラッシュを落とした Web の配信元 */
function webBase(): string {
  return env.WEB_BASE_URL.replace(/\/+$/, '');
}
