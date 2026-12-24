import { Module } from '@nestjs/common';
import { BusinessCoreModule } from '../../core/business/business-core.module';
import { IdentityModule } from './identity/identity.module';
import { LedgerModule } from './ledger/ledger.module';

/** #2194 店向けの口（/v1/business）。業務の範囲ごとに 1 モジュールを足す */
@Module({ imports: [BusinessCoreModule, IdentityModule, LedgerModule] })
export class BusinessModule {}
