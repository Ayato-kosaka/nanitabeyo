import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../core/ledger';
import { PartnerModule } from '../../partner/partner.module';
import { PosConnectionController } from './pos-connection.controller';
import { PosConnectionService } from './pos-connection.service';

/** #2194 設定 > 連携の、POS との接続 */
@Module({
  imports: [LedgerCoreModule, PartnerModule],
  controllers: [PosConnectionController],
  providers: [PosConnectionService],
})
export class PosConnectionModule {}
