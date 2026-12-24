import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../core/ledger';
import { LedgerController } from './ledger.controller';
import { LedgerService } from './ledger.service';

/** #2194 予約台帳の口（1 日ぶんを読む・続きを読む・操作を送る） */
@Module({
  imports: [LedgerCoreModule],
  controllers: [LedgerController],
  providers: [LedgerService],
})
export class LedgerModule {}
