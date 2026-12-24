import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import {
  addAccountInput,
  addVideoInput,
  confirmAccountInput,
  type GuestPostPage,
  guestPostsInput,
  previewVideoInput,
  type SocialAccount,
  type StoreVideo,
  updateVideoInput,
  type VideoList,
  type VideoPreview,
} from '@shared/contracts/storeVideos';
import type { z } from 'zod';
import {
  type ActorContext,
  CurrentActor,
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { SocialAccountsService } from './social-accounts.service';
import { VideosService } from './videos.service';

@Controller('v1/business/stores/:storeId')
export class VideosController {
  constructor(
    private readonly videos: VideosService,
    private readonly accounts: SocialAccountsService,
  ) {}

  @Get('videos')
  @RequireBusinessPermission('menu:write')
  list(@CurrentStore() store: StoreContext): Promise<VideoList> {
    return this.videos.list(store);
  }

  @Get('videos/guest-posts')
  @RequireBusinessPermission('menu:write')
  guestPosts(
    @CurrentStore() store: StoreContext,
    @ZodQuery(guestPostsInput) input: z.output<typeof guestPostsInput>,
  ): Promise<GuestPostPage> {
    return this.videos.guestPosts(store, input);
  }

  @Post('videos/preview')
  @HttpCode(200)
  @RequireBusinessPermission('menu:write')
  preview(
    @CurrentStore() store: StoreContext,
    @ZodBody(previewVideoInput) { url }: z.output<typeof previewVideoInput>,
  ): Promise<VideoPreview> {
    return this.videos.preview(store, url);
  }

  @Post('videos')
  @RequireBusinessPermission('menu:write')
  add(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(addVideoInput) input: z.output<typeof addVideoInput>,
  ): Promise<StoreVideo> {
    return this.videos.add(store, actor, input);
  }

  @Patch('videos/:videoId')
  @RequireBusinessPermission('menu:write')
  update(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @IdParam('videoId') videoId: string,
    @ZodBody(updateVideoInput) input: z.output<typeof updateVideoInput>,
  ): Promise<StoreVideo> {
    return this.videos.update(store, actor, videoId, input);
  }

  @Delete('videos/:videoId')
  @HttpCode(204)
  @RequireBusinessPermission('menu:write')
  remove(
    @CurrentStore() store: StoreContext,
    @IdParam('videoId') videoId: string,
  ): Promise<void> {
    return this.videos.remove(store, videoId);
  }

  @Post('social-accounts')
  @RequireBusinessPermission('menu:write')
  addAccount(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(addAccountInput) input: z.output<typeof addAccountInput>,
  ): Promise<SocialAccount> {
    return this.accounts.add(store, actor, input);
  }

  @Post('social-accounts/:accountId/confirm')
  @HttpCode(200)
  @RequireBusinessPermission('menu:write')
  confirmAccount(
    @CurrentStore() store: StoreContext,
    @IdParam('accountId') accountId: string,
    @ZodBody(confirmAccountInput) { url }: z.output<typeof confirmAccountInput>,
  ): Promise<SocialAccount> {
    return this.accounts.confirm(store, accountId, url);
  }

  @Delete('social-accounts/:accountId')
  @HttpCode(204)
  @RequireBusinessPermission('menu:write')
  removeAccount(
    @CurrentStore() store: StoreContext,
    @IdParam('accountId') accountId: string,
  ): Promise<void> {
    return this.accounts.remove(store, accountId);
  }
}
