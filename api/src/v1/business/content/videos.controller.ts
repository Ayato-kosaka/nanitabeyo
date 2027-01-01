import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import {
  addAccountInput,
  addVideoInput,
  type GuestPostPage,
  guestPostsInput,
  previewVideoInput,
  removeAccountInput,
  type SocialAccount,
  type SocialAccountList,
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
  ): Promise<StoreVideo | null> {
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

  /**
   * 店舗の SNS アカウントは基本情報の画面で扱うため、3 つとも店舗情報の変更の権限とする。
   * 閉店した店舗でも基本情報（GET page）は読めるため、一覧も読めるようにする
   */
  @Get('social-accounts')
  @RequireBusinessPermission('store_profile:write', { allowsClosedStore: true })
  async listAccounts(
    @CurrentStore() store: StoreContext,
  ): Promise<SocialAccountList> {
    return { accounts: await this.accounts.list(store) };
  }

  @Post('social-accounts')
  @RequireBusinessPermission('store_profile:write')
  addAccount(
    @CurrentStore() store: StoreContext,
    @ZodBody(addAccountInput) input: z.output<typeof addAccountInput>,
  ): Promise<SocialAccount> {
    return this.accounts.add(store, input);
  }

  /** 公開データの SNS も外せるため、行の ID ではなく、サービスと URL で指定する */
  @Delete('social-accounts')
  @HttpCode(204)
  @RequireBusinessPermission('store_profile:write')
  removeAccount(
    @CurrentStore() store: StoreContext,
    @ZodQuery(removeAccountInput) input: z.output<typeof removeAccountInput>,
  ): Promise<void> {
    return this.accounts.remove(store, input);
  }
}
