import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../core/ledger';
import { PracticeSiteAdapter } from '../../mock/site-controller/practice-site.adapter';
import { PracticeSiteController } from '../../mock/site-controller/practice-site.controller';
import { PracticeSiteService } from '../../mock/site-controller/practice-site.service';
import { ChannelInboundService } from './channel-inbound.service';
import { ChannelLinks } from './channel-links.service';
import { ChannelNotices } from './channel-notices.service';
import { ChannelOutboundService } from './channel-outbound.service';
import { ChannelReconcileService } from './channel-reconcile.service';
import { ChannelsController } from './channels.controller';
import { ChannelsService } from './channels.service';
import {
  SITE_ADAPTERS,
  type SiteControllerAdapter,
} from './site-controller.adapter';

/** #2194 サイトコントローラーとの連携（受ける・送る・止める） */
@Module({
  imports: [LedgerCoreModule],
  controllers: [ChannelsController, PracticeSiteController],
  providers: [
    ChannelLinks,
    ChannelInboundService,
    ChannelOutboundService,
    ChannelNotices,
    ChannelReconcileService,
    ChannelsService,
    PracticeSiteAdapter,
    PracticeSiteService,
    // 本物の相手が決まったら、ここに足す
    {
      provide: SITE_ADAPTERS,
      inject: [PracticeSiteAdapter],
      useFactory: (
        ...adapters: SiteControllerAdapter[]
      ): SiteControllerAdapter[] => adapters,
    },
  ],
  exports: [
    ChannelInboundService,
    ChannelOutboundService,
    ChannelReconcileService,
  ],
})
export class ChannelsModule {}
