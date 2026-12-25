import { Controller, Get } from '@nestjs/common';
import {
  type SharedStore,
  sharedStoreInput,
  type SharedStoreView,
} from '@shared/contracts/ops';
import type { z } from 'zod';
import {
  type ActorContext,
  CurrentActor,
  IdParam,
  notFound,
  RequireOperator,
  ZodQuery,
} from '../../../core/business';
import { SharedStoresService } from './shared-stores.service';

/** #2194 店舗が共有している画面の確認。書き込みの API は置かない */
@Controller('v1/admin/shared-stores')
export class SharedStoresController {
  constructor(private readonly stores: SharedStoresService) {}

  @Get()
  @RequireOperator()
  list(): Promise<SharedStore[]> {
    return this.stores.list();
  }

  @Get(':storeId')
  @RequireOperator()
  view(
    @IdParam('storeId') storeId: string,
    @CurrentActor() actor: ActorContext,
    @ZodQuery(sharedStoreInput) { date }: z.output<typeof sharedStoreInput>,
  ): Promise<SharedStoreView> {
    if (actor.kind !== 'operator') throw notFound('NOT_FOUND');
    return this.stores.view(actor, storeId, date);
  }
}
