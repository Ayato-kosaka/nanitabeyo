import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../../core/ledger';
import { MenusModule } from '../../menus/menus.module';
import { FutureImport } from './future-import';
import { GuestImport } from './guest-import';
import { ImportFiles } from './import-files';
import { ImportPlanner } from './import-planner';
import { ImportRunner } from './import-runner';
import { ImportsController } from './imports.controller';
import { ImportsService } from './imports.service';
import { MenuImport } from './menu-import';
import { PastImport } from './past-import';

/** #2194 ほかの予約台帳・表計算からの取り込み */
@Module({
  imports: [LedgerCoreModule, MenusModule],
  controllers: [ImportsController],
  providers: [
    FutureImport,
    GuestImport,
    ImportFiles,
    ImportPlanner,
    ImportRunner,
    ImportsService,
    MenuImport,
    PastImport,
  ],
  exports: [ImportRunner],
})
export class ImportsModule {}
