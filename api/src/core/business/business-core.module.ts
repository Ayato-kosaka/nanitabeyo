import { Global, Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AuthModule } from '../auth/auth.module';
import { LoggerModule } from '../logger/logger.module';
import { BusinessAccessRepository } from './access.repository';
import { AuditService } from './audit.service';
import { BackgroundWrites } from './background-writes';
import { BusinessAccessGuard } from './business-access.guard';
import { BusinessContextService } from './business-context';
import { BusinessTransaction } from './business-transaction';
import { RouteAccessCheck } from './route-access.check';

/** #2194 店向け・予約の口が共通で使う «誰が・どの店で・してよいか・残す» の部品 */
@Global()
@Module({
  imports: [
    AuthModule,
    LoggerModule,
    DiscoveryModule,
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: 120 }]),
  ],
  providers: [
    BusinessAccessRepository,
    BusinessAccessGuard,
    BusinessContextService,
    BusinessTransaction,
    AuditService,
    BackgroundWrites,
    RouteAccessCheck,
  ],
  exports: [
    BusinessAccessRepository,
    BusinessAccessGuard,
    BusinessContextService,
    BusinessTransaction,
    AuditService,
    BackgroundWrites,
    RouteAccessCheck,
    ThrottlerModule,
  ],
})
export class BusinessCoreModule {}
