import { Controller, Get } from '@nestjs/common';
import {
  homeInput,
  type HomeInput,
  type StoreHome,
} from '@shared/contracts/home';
import {
  CurrentStore,
  RequireBusinessPermission,
  type StoreContext,
  ZodQuery,
} from '../../../core/business';
import { StoreHomeService } from './store-home.service';

/** #2242 ホーム。台帳を見られる人が開く。掲載の実績は、分析を見る権限がある人にだけ返す */
@Controller('v1/business/stores/:storeId/home')
export class StoreHomeController {
  constructor(private readonly home: StoreHomeService) {}

  @Get()
  @RequireBusinessPermission('reservation:read')
  read(
    @CurrentStore() store: StoreContext,
    @ZodQuery(homeInput) input: HomeInput,
  ): Promise<StoreHome> {
    return this.home.read(store, input);
  }
}
