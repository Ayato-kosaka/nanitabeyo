import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../core/ledger';
import { InboxController } from './inbox.controller';
import { InboxService } from './inbox.service';

@Module({
  imports: [LedgerCoreModule],
  controllers: [InboxController],
  providers: [InboxService],
})
export class InboxModule {}
