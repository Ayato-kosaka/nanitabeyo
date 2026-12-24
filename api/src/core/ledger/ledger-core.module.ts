import { Module } from '@nestjs/common';
import { BusinessCoreModule } from '../business/business-core.module';
import { CloudTasksModule } from '../cloud-tasks/cloud-tasks.module';
import { LoggerModule } from '../logger/logger.module';
import { DeviceWatcher } from './device-watcher';
import { LedgerClock } from './ledger-clock';
import { LedgerReader } from './ledger-reader';
import { LedgerSignal } from './ledger-signal';
import { LedgerWriter } from './ledger-writer';
import { LedgerRepository } from './ledger.repository';
import { OutboxDispatcher, OutboxRegistry } from './outbox';
import { PracticeStore } from './practice-store';

/** #2194 予約台帳の読み書きと、外へ送る係。台帳に触るモジュールはこれを import する */
@Module({
  imports: [BusinessCoreModule, CloudTasksModule, LoggerModule],
  providers: [
    LedgerRepository,
    LedgerReader,
    LedgerWriter,
    LedgerClock,
    DeviceWatcher,
    LedgerSignal,
    OutboxRegistry,
    OutboxDispatcher,
    PracticeStore,
  ],
  exports: [
    LedgerRepository,
    LedgerReader,
    LedgerWriter,
    LedgerClock,
    OutboxRegistry,
    OutboxDispatcher,
    PracticeStore,
  ],
})
export class LedgerCoreModule {}
