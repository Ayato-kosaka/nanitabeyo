// api/src/v1/restaurants/restaurants.profile.spec.ts
//
// #2194 GET /v1/restaurants/:id/profile が «自前の表だけ» で答えることを固定する。
// 選び方そのものは restaurant-profile.spec.ts が持つ。

jest.mock('../../core/config/env', () => ({
  env: new Proxy(
    {},
    { get: (_t, key: string) => (key === 'DB_POOL_MAX' ? 1 : `test-${key}`) },
  ),
}));

import { NotFoundException } from '@nestjs/common';
import { RestaurantsService } from './restaurants.service';
import { RestaurantsRepository } from './restaurants.repository';
import { RestaurantsAssembler } from './restaurants.assembler';
import { ExternalApiService } from '../../core/external-api/external-api.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AppLoggerService } from '../../core/logger/logger.service';
import { DishesRepository } from '../dishes/dishes.repository';
import { DishMediaService } from '../dish-media/dish-media.service';
import { DishMediaRepository } from '../dish-media/dish-media.repository';
import { LocationsService } from '../locations/locations.service';

const RESTAURANT_ID = '11111111-1111-4111-8111-111111111111';

const buildService = (source: unknown) => {
  // 触った時点で落とす。店を開くたびに外部 API を呼ぶ形へ戻ったら気づけるように
  const externalApi = new Proxy(
    {},
    {
      get: (_t, key) => {
        throw new Error(`外部 API を呼ぼうとした: ${String(key)}`);
      },
    },
  ) as ExternalApiService;

  return new RestaurantsService(
    {
      findRestaurantProfileSource: jest.fn().mockResolvedValue(source),
    } as unknown as RestaurantsRepository,
    {} as RestaurantsAssembler,
    externalApi,
    {
      withTransaction: jest.fn((fn: (tx: never) => unknown) => fn({} as never)),
    } as unknown as PrismaService,
    { debug: jest.fn() } as unknown as AppLoggerService,
    {} as DishesRepository,
    {} as DishMediaService,
    {} as DishMediaRepository,
    {} as LocationsService,
  );
};

describe('RestaurantsService.getRestaurantProfile (#2194)', () => {
  it('外部 API を呼ばずに、保存してある行だけで答える', async () => {
    const service = buildService({
      address: '東京都渋谷区道玄坂1-2-3',
      latitude: 35.6581,
      longitude: 139.6975,
      restaurant_links: [
        {
          kind: 'phone',
          value: '+81300001234',
          source: 'open_data',
          fetched_at: new Date('2026-09-01T00:00:00Z'),
        },
      ],
    });

    await expect(service.getRestaurantProfile(RESTAURANT_ID)).resolves.toEqual({
      address: '東京都渋谷区道玄坂1-2-3',
      phone: { e164: '+81300001234', display: '03-0000-1234' },
      links: [],
      mapCenter: { lat: 35.6581, lng: 139.6975 },
    });
  });

  it('無い店は 404', async () => {
    await expect(
      buildService(null).getRestaurantProfile(RESTAURANT_ID),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
