import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../core/ledger';
import { CalendarService } from './calendar.service';
import { LedgerController } from './ledger.controller';
import { LedgerService } from './ledger.service';

/** #2194 予約台帳の口（1 日ぶんを読む・続きを読む・操作を送る） */
@Module({
  imports: [LedgerCoreModule],
  controllers: [LedgerController],
  providers: [CalendarService, LedgerService],
  // POS の画面の中で開く台帳（v1/partner）が、同じ読み書きを使う
  exports: [CalendarService, LedgerService],
})
export class LedgerModule {}
