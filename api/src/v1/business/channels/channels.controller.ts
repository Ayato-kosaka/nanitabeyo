import { Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  channelEventsInput,
  type ChannelEvents,
  type ChannelMappings,
  type ChannelOverview,
  channelStatusInput,
  connectChannelInput,
  mapChannelInput,
} from '@shared/contracts/channels';
import type { z } from 'zod';
import {
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  type StoreContext,
  ThrottleAuth,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { ChannelsService } from './channels.service';

@Controller('v1/business/stores/:storeId/channels')
export class ChannelsController {
  constructor(private readonly channels: ChannelsService) {}

  @Get()
  @RequireBusinessPermission('reservation:read')
  overview(@CurrentStore() store: StoreContext): Promise<ChannelOverview> {
    return this.channels.overview(store);
  }

  @Post('site-controller')
  @HttpCode(200)
  @RequireBusinessPermission('integration:write')
  async connect(
    @CurrentStore() store: StoreContext,
    @ZodBody(connectChannelInput) input: z.output<typeof connectChannelInput>,
  ): Promise<ChannelOverview> {
    await this.channels.connect(store, input.adapter);
    return this.channels.overview(store);
  }

  @Put('site-controller/status')
  @RequireBusinessPermission('integration:write')
  async setStatus(
    @CurrentStore() store: StoreContext,
    @ZodBody(channelStatusInput) input: z.output<typeof channelStatusInput>,
  ): Promise<ChannelOverview> {
    await this.channels.setStatus(store, input.status);
    return this.channels.overview(store);
  }

  /** いますぐ照合する。相手に一覧を取りに行くので、続けては押せない */
  @Post('site-controller/check')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireBusinessPermission('reservation:write')
  async check(@CurrentStore() store: StoreContext): Promise<ChannelOverview> {
    await this.channels.check(store);
    return this.channels.overview(store);
  }

  @Get('site-controller/mappings')
  @RequireBusinessPermission('reservation:read')
  mappings(@CurrentStore() store: StoreContext): Promise<ChannelMappings> {
    return this.channels.mappings(store);
  }

  @Put('site-controller/mappings/:id')
  @RequireBusinessPermission('integration:write')
  async map(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
    @ZodBody(mapChannelInput) input: z.output<typeof mapChannelInput>,
  ): Promise<ChannelMappings> {
    await this.channels.map(store, id, input.internalId);
    return this.channels.mappings(store);
  }

  /** 届いたものの記録。だれの予約かは台帳で見る（ここには出さない） */
  @Get('site-controller/events')
  @RequireBusinessPermission('reservation:read')
  events(
    @CurrentStore() store: StoreContext,
    @ZodQuery(channelEventsInput) input: z.output<typeof channelEventsInput>,
  ): Promise<ChannelEvents> {
    return this.channels.events(store, input);
  }
}
