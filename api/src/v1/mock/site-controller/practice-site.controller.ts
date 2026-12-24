import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  type PracticeSite,
  type PracticeSiteInput,
  practiceSiteInput,
} from '@shared/contracts/channels';
import {
  CurrentStore,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
} from '../../../core/business';
import { PracticeSiteService } from './practice-site.service';

/** #2194 お試しの相手の画面。お試しの相手につないだ店でだけ開く（ほかは 404） */
@Controller('v1/business/stores/:storeId/channels/practice-site')
export class PracticeSiteController {
  constructor(private readonly site: PracticeSiteService) {}

  @Get()
  @RequireBusinessPermission('reservation:read')
  read(@CurrentStore() store: StoreContext): Promise<PracticeSite> {
    return this.site.read(store);
  }

  @Post()
  @HttpCode(200)
  @RequireBusinessPermission('reservation:write')
  async act(
    @CurrentStore() store: StoreContext,
    @ZodBody(practiceSiteInput) input: PracticeSiteInput,
  ): Promise<PracticeSite> {
    await this.site.act(store, input);
    return this.site.read(store);
  }
}
