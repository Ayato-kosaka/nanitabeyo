import { Controller, Delete, Get, HttpCode, Put } from '@nestjs/common';
import {
  type ItemPostCounts,
  type ItemPosts,
  itemPostsInput,
} from '@shared/contracts/menus';
import type { z } from 'zod';
import {
  type ActorContext,
  CurrentActor,
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  type StoreContext,
  ZodQuery,
} from '../../../core/business';
import { ItemPostsService } from './item-posts.service';

/** #2246 料理と、お客様の投稿の関連付け */
@Controller('v1/business/stores/:storeId/menu-items/:itemId/posts')
@RequireBusinessPermission('menu:write')
export class ItemPostsController {
  constructor(private readonly posts: ItemPostsService) {}

  @Get()
  list(
    @CurrentStore() store: StoreContext,
    @IdParam('itemId') itemId: string,
    @ZodQuery(itemPostsInput) input: z.output<typeof itemPostsInput>,
  ): Promise<ItemPosts> {
    return this.posts.list(store, itemId, input);
  }

  @Get('counts')
  counts(
    @CurrentStore() store: StoreContext,
    @IdParam('itemId') itemId: string,
  ): Promise<ItemPostCounts> {
    return this.posts.counts(store, itemId);
  }

  @Put(':dishMediaId')
  @HttpCode(204)
  link(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @IdParam('itemId') itemId: string,
    @IdParam('dishMediaId') dishMediaId: string,
  ): Promise<void> {
    return this.posts.link(store, actor, itemId, dishMediaId);
  }

  @Delete(':dishMediaId')
  @HttpCode(204)
  unlink(
    @CurrentStore() store: StoreContext,
    @IdParam('itemId') itemId: string,
    @IdParam('dishMediaId') dishMediaId: string,
  ): Promise<void> {
    return this.posts.unlink(store, itemId, dishMediaId);
  }
}
