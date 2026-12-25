// api/src/share/restaurant-page.controller.spec.ts
//
// #2194 `/s/restaurants/:id` を HTTP で叩き、経路・ヘッダ・店の選び方を固定する。
// （サイトマップが `:restaurantId` に食われる、JSON に包まれる、は型では見つからない）

jest.mock('../core/config/env', () => ({
  env: { WEB_BASE_URL: 'https://app.nanitabeyo.net/' },
}));

import { NotFoundException, type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import request = require('supertest');

import { ResponseWrapInterceptor } from '../core/interceptors/response-wrap.interceptor';
import { AppLoggerService } from '../core/logger/logger.service';
import { StorageService } from '../core/storage/storage.service';
import { RestaurantsService } from '../v1/restaurants/restaurants.service';
import { RestaurantPageController } from './restaurant-page.controller';

const ID = '11111111-1111-4111-8111-111111111111';

const restaurants = {
  getRestaurantById: jest.fn(),
  getRestaurantProfile: jest.fn(),
  getRestaurantOpeningHours: jest.fn(),
  getRestaurantCoverImage: jest.fn(),
  listRestaurantsForSitemap: jest.fn(),
};
const storage = { generateSignedUrl: jest.fn() };

let app: INestApplication;

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    controllers: [RestaurantPageController],
    providers: [
      { provide: RestaurantsService, useValue: restaurants },
      { provide: StorageService, useValue: storage },
      { provide: AppLoggerService, useValue: { error: jest.fn() } },
    ],
  }).compile();
  app = moduleRef.createNestApplication();
  // 本番と同じく «全部を JSON に包む» 層を挟む。除外の印が無ければ依存を触って落ちる
  app.useGlobalInterceptors(
    new ResponseWrapInterceptor(
      {} as never,
      new Reflector(),
      {} as never,
      {} as never,
    ),
  );
  await app.init();
});
afterAll(() => app.close());

beforeEach(() => {
  jest.resetAllMocks();
  restaurants.getRestaurantById.mockResolvedValue({
    restaurant: { id: ID, name: '麺屋 はる', country_code: 'JP' },
    meta: { reviewCount: 0, averageRating: 0 },
  });
  restaurants.getRestaurantProfile.mockResolvedValue({
    address: '東京都渋谷区道玄坂1-2-3',
    phone: null,
    links: [],
    mapCenter: { lat: 35.6581, lng: 139.6975 },
    isManagedByStore: false,
    isClosed: false,
  });
  restaurants.getRestaurantOpeningHours.mockResolvedValue({
    days: [],
    sources: [],
    fetchedAt: null,
  });
  restaurants.getRestaurantCoverImage.mockResolvedValue({
    path: 'production/dish_media/x/thumbnail_path/a.jpg',
    isFromPost: true,
  });
});

const get = (path: string) => request(app.getHttpServer()).get(path);

describe('GET /s/restaurants/:id (#2194)', () => {
  it('HTML をそのまま返す（JSON に包まない）', async () => {
    const res = await get(`/s/restaurants/${ID}`).expect(200);

    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['cache-control']).toContain('s-maxage=3600');
    expect(res.text).toMatch(/^<!doctype html>/);
    expect(res.text).toContain('<h1>麺屋 はる</h1>');
    expect(res.text).toContain('content="index,follow');
  });

  it('?l= が付いた共有リンクは、その言語の店詳細へ送る', async () => {
    const res = await get(`/s/restaurants/${ID}?l=ko-KR`).expect(200);

    expect(res.text).toContain('<html lang="ko-KR"');
    expect(res.text).toContain(
      `location.replace("https://app.nanitabeyo.net/ko-KR/restaurant/${ID}")`,
    );
  });

  it('知らない言語・複数の言語が来ても、遷移先を組み立てられる言語へ落とす', async () => {
    const evil = await get(
      `/s/restaurants/${ID}?l=${encodeURIComponent('"/>//evil.example')}`,
    ).expect(200);
    expect(evil.text).not.toContain('evil.example');

    // 配列で来た値は «共有ではない» 扱い
    await get(`/s/restaurants/${ID}?l=ja-JP&l=en-US`).expect(200);
  });

  it('投稿の絵が無く、レビューも営業時間も無い店は索引に載せない', async () => {
    restaurants.getRestaurantCoverImage.mockResolvedValue({
      path: 'production/restaurants/x/image_path/a.jpg',
      isFromPost: false,
    });
    const res = await get(`/s/restaurants/${ID}`).expect(200);
    expect(res.text).toContain('content="noindex,follow"');
  });

  it('ID の形をしていない文字列と、無い店は 404', async () => {
    await get('/s/restaurants/not-a-restaurant').expect(404);
    expect(restaurants.getRestaurantById).not.toHaveBeenCalled();

    restaurants.getRestaurantById.mockRejectedValue(new NotFoundException());
    await get(`/s/restaurants/${ID}`).expect(404);
  });
});

describe('GET /s/restaurants/:id/og-image (#2194)', () => {
  it('毎回署名し直した画像へ 302 で送る', async () => {
    storage.generateSignedUrl.mockResolvedValue('https://storage.example/x');
    const res = await get(`/s/restaurants/${ID}/og-image`).expect(302);
    expect(res.headers.location).toBe('https://storage.example/x');
  });

  it('絵の無い店は 404', async () => {
    restaurants.getRestaurantCoverImage.mockResolvedValue(null);
    await get(`/s/restaurants/${ID}/og-image`).expect(404);
  });
});

describe('GET /s/restaurants/sitemap.xml (#2194)', () => {
  it('店の ID として読まれず、店ページの一覧を返す', async () => {
    restaurants.listRestaurantsForSitemap.mockResolvedValue([
      { id: ID, lastPostedAt: new Date('2026-12-20T10:00:00Z') },
    ]);
    const res = await get('/s/restaurants/sitemap.xml').expect(200);

    expect(res.headers['content-type']).toContain('application/xml');
    expect(res.text).toContain(
      `<url><loc>https://app.nanitabeyo.net/s/restaurants/${ID}</loc><lastmod>2026-12-20</lastmod></url>`,
    );
  });
});
