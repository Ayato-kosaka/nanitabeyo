import { Controller, Get, Post, type Type } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import {
  PublicBusinessRoute,
  RequireBusinessLogin,
  RequireBusinessPermission,
} from './access.decorators';
import { BusinessAccessGuard } from './business-access.guard';
import { RouteAccessCheck } from './route-access.check';

const start = async (controller: Type) => {
  const module = await Test.createTestingModule({
    imports: [DiscoveryModule],
    controllers: [controller],
    providers: [RouteAccessCheck],
  })
    .overrideGuard(BusinessAccessGuard)
    .useValue({ canActivate: () => true })
    .compile();
  await module.init();
  const routes = module.get(RouteAccessCheck).listRoutes();
  await module.close();
  return routes;
};

describe('RouteAccessCheck', () => {
  it('«誰が来てよいか» が全部に付いていれば起動する', async () => {
    @Controller('v1/business/stores/:storeId')
    class Complete {
      @Get('tables')
      @RequireBusinessPermission('reservation:read')
      list() {}
      @Get('me')
      @RequireBusinessLogin()
      me() {}
      @Post('hook')
      @PublicBusinessRoute('署名で確かめる')
      hook() {}
    }
    const routes = await start(Complete);
    expect(routes.map((route) => [route.path, route.rule?.kind])).toEqual([
      ['/v1/business/stores/:storeId/tables', 'permission'],
      ['/v1/business/stores/:storeId/me', 'login'],
      ['/v1/business/stores/:storeId/hook', 'public'],
    ]);
  });

  it('付け忘れた口が 1 つでもあれば起動しない', async () => {
    @Controller('v1/business/stores/:storeId')
    class Forgotten {
      @Get('tables')
      @RequireBusinessPermission('reservation:read')
      list() {}
      @Post('tables')
      create() {}
    }
    await expect(start(Forgotten)).rejects.toThrow('Forgotten.create');
  });

  it('権限を求めるのに、どの店・事業者の権限か決まらない口も止める', async () => {
    @Controller('v1/partner/tables')
    class Nowhere {
      @Get()
      @RequireBusinessPermission('reservation:read')
      list() {}
    }
    await expect(start(Nowhere)).rejects.toThrow('Nowhere.list');
  });

  it('一般向けの口は対象にしない', async () => {
    @Controller('v1/restaurants')
    class Consumer {
      @Get()
      list() {}
    }
    await expect(start(Consumer)).resolves.toEqual([]);
  });
});
