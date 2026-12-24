import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../core/ledger';
import { GuestChangesService } from './guest-changes.service';
import { GuestEraserService } from './guest-eraser.service';
import { GuestLinkerService } from './guest-linker.service';
import { GuestsController } from './guests.controller';
import { GuestsRepository } from './guests.repository';
import { GuestsService } from './guests.service';

/** #2194 顧客（来店の履歴・好み・アレルギー・タグ・統合・お断り・消去） */
@Module({
  imports: [LedgerCoreModule],
  controllers: [GuestsController],
  providers: [
    GuestsRepository,
    GuestsService,
    GuestChangesService,
    GuestEraserService,
    GuestLinkerService,
  ],
  exports: [GuestsService, GuestChangesService],
})
export class GuestsModule {}
