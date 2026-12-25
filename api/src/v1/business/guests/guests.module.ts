import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../core/ledger';
import { GuestChangesService } from './guest-changes.service';
import { GuestEraseRequests } from './guest-erase-requests.service';
import { GuestEraserService } from './guest-eraser.service';
import { GuestLinkerService } from './guest-linker.service';
import { GuestRetentionService } from './guest-retention.service';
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
    GuestEraseRequests,
    GuestLinkerService,
    GuestRetentionService,
  ],
  exports: [
    GuestsService,
    GuestChangesService,
    GuestLinkerService,
    GuestRetentionService,
  ],
})
export class GuestsModule {}
