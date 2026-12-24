import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import {
  createNewsInput,
  type NewsList,
  type StoreNews,
  updateNewsInput,
} from '@shared/contracts/storeNews';
import type { z } from 'zod';
import {
  type ActorContext,
  CurrentActor,
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
} from '../../../core/business';
import { NewsService } from './news.service';

@Controller('v1/business/stores/:storeId/news')
export class NewsController {
  constructor(private readonly news: NewsService) {}

  @Get()
  @RequireBusinessPermission('store_profile:write')
  list(@CurrentStore() store: StoreContext): Promise<NewsList> {
    return this.news.list(store);
  }

  @Post()
  @RequireBusinessPermission('store_profile:write')
  create(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(createNewsInput) input: z.output<typeof createNewsInput>,
  ): Promise<StoreNews> {
    return this.news.create(store, actor, input);
  }

  @Patch(':newsId')
  @RequireBusinessPermission('store_profile:write')
  update(
    @CurrentStore() store: StoreContext,
    @IdParam('newsId') newsId: string,
    @ZodBody(updateNewsInput) input: z.output<typeof updateNewsInput>,
  ): Promise<StoreNews> {
    return this.news.update(store, newsId, input);
  }

  @Delete(':newsId')
  @HttpCode(204)
  @RequireBusinessPermission('store_profile:write')
  remove(
    @CurrentStore() store: StoreContext,
    @IdParam('newsId') newsId: string,
  ): Promise<void> {
    return this.news.remove(store, newsId);
  }
}
