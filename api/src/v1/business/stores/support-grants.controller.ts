import { Controller, Delete, Get, HttpCode, Post } from '@nestjs/common';
import {
  supportGrantInput,
  type SupportGrantState,
} from '@shared/contracts/ops';
import type { z } from 'zod';
import {
  type BusinessRequest,
  CurrentLogin,
  CurrentStore,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
} from '../../../core/business';
import { SupportGrantsService } from './support-grants.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;

/** #2194 運営への画面の共有。だれが許可したかを残すため、共用端末からは操作できない */
@Controller('v1/business/stores/:storeId/support-grant')
export class SupportGrantsController {
  constructor(private readonly grants: SupportGrantsService) {}

  @Get()
  @RequireBusinessPermission('booking_settings:write', { allow: ['member'] })
  read(@CurrentStore() store: StoreContext): Promise<SupportGrantState> {
    return this.grants.read(store);
  }

  @Post()
  @HttpCode(200)
  @RequireBusinessPermission('booking_settings:write', { allow: ['member'] })
  start(
    @CurrentStore() store: StoreContext,
    @CurrentLogin() { userId }: Login,
    @ZodBody(supportGrantInput) input: z.output<typeof supportGrantInput>,
  ): Promise<SupportGrantState> {
    return this.grants.start(store, userId, input);
  }

  @Delete()
  @HttpCode(204)
  @RequireBusinessPermission('booking_settings:write', { allow: ['member'] })
  stop(@CurrentStore() store: StoreContext): Promise<void> {
    return this.grants.stop(store);
  }
}
