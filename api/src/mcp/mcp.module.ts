import { Module } from '@nestjs/common';
import { BusinessCoreModule } from '../core/business/business-core.module';
import { LedgerCoreModule } from '../core/ledger';
import { LoggerModule } from '../core/logger/logger.module';
import { SafeFetchModule } from '../core/safe-fetch/safe-fetch.module';
import { BookingModule } from '../v1/business/booking/booking.module';
import { GuestsModule } from '../v1/business/guests/guests.module';
import { IdentityModule } from '../v1/business/identity/identity.module';
import { LedgerModule } from '../v1/business/ledger/ledger.module';
import { PaymentsModule } from '../v1/business/payments/payments.module';
import { GuestBookingModule } from '../v1/guest-booking/guest-booking.module';
import { AccessTokens } from './business/access-tokens';
import { BusinessMcpController } from './business/business-mcp.controller';
import { StoreSessions } from './business/store-sessions';
import { StoreTools } from './business/store-tools';
import {
  AiConnectionsController,
  AiConsentController,
} from './connections/ai-connections.controller';
import { AiConnections } from './connections/ai-connections.service';
import { AiConsentService } from './connections/ai-consent.service';
import { GuestMcpController } from './guest/guest-mcp.controller';
import { GuestTools } from './guest/guest-tools';
import { AuthorizationService } from './oauth/authorization.service';
import { OAuthClients } from './oauth/oauth-clients.service';
import { OAuthController } from './oauth/oauth.controller';
import { RateLimits } from './server/rate-limits';

/** #2281 AI サービスからの予約の操作（利用者向け /mcp・店舗の担当者向け /mcp/business・認可 /oauth） */
@Module({
  imports: [
    BusinessCoreModule,
    LoggerModule,
    SafeFetchModule,
    LedgerCoreModule,
    LedgerModule,
    BookingModule,
    GuestsModule,
    GuestBookingModule,
    PaymentsModule,
    IdentityModule,
  ],
  controllers: [
    OAuthController,
    AiConsentController,
    AiConnectionsController,
    GuestMcpController,
    BusinessMcpController,
  ],
  providers: [
    AuthorizationService,
    OAuthClients,
    AiConnections,
    AiConsentService,
    AccessTokens,
    StoreSessions,
    StoreTools,
    GuestTools,
    RateLimits,
  ],
})
export class McpModule {}
