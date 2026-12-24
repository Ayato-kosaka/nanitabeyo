import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../core/ledger';
import { NodeSafeFetchTransport } from '../../core/safe-fetch/node-safe-fetch.transport';
import { BookingModule } from '../business/booking/booking.module';
import { GuestsModule } from '../business/guests/guests.module';
import { LedgerModule } from '../business/ledger/ledger.module';
import { EmbedSessionGuard } from './embed-session.guard';
import { EmbedStoreController } from './embed-store.controller';
import { EmbedController } from './embed.controller';
import { EmbedService } from './embed.service';
import { PartnerConnections } from './partner-connections';
import { PartnerEvents } from './partner-events.service';
import { PartnerKeyGuard } from './partner-key.guard';
import { PartnerReader } from './partner-reader.service';
import { PartnerWebhooks } from './partner-webhooks.service';
import { PartnerController } from './partner.controller';
import { TicketsService } from './tickets.service';
import { WebhookSender } from './webhook-sender';

/** #2194 POS との連携（伝票の反映・予約の参照・変化の通知・台帳の埋め込み） */
@Module({
  imports: [LedgerCoreModule, LedgerModule, BookingModule, GuestsModule],
  controllers: [PartnerController, EmbedController, EmbedStoreController],
  providers: [
    PartnerConnections,
    PartnerKeyGuard,
    PartnerReader,
    TicketsService,
    PartnerEvents,
    PartnerWebhooks,
    WebhookSender,
    NodeSafeFetchTransport,
    EmbedService,
    EmbedSessionGuard,
  ],
  exports: [PartnerConnections, PartnerWebhooks],
})
export class PartnerModule {}
