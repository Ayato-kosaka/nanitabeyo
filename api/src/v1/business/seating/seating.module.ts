import { Module, type OnModuleInit } from '@nestjs/common';
import type { SeatingTrigger } from '@shared/contracts/seating';
import { LedgerCoreModule, OutboxRegistry } from '../../../core/ledger';
import { AutoSeating, planSeating, SEATING_TOPIC } from './auto-seating';
import { SeatingController } from './seating.controller';

/** #2194 自動配席と、締めの差分 */
@Module({
  imports: [LedgerCoreModule],
  controllers: [SeatingController],
  providers: [AutoSeating],
  exports: [AutoSeating],
})
export class SeatingModule implements OnModuleInit {
  constructor(
    private readonly outbox: OutboxRegistry,
    private readonly seating: AutoSeating,
  ) {}

  onModuleInit(): void {
    this.outbox.plan(planSeating);
    this.outbox.handle(SEATING_TOPIC, ({ storeId, payload }) =>
      this.seating.runAuto(
        storeId,
        payload.serviceDate as string,
        payload.trigger as SeatingTrigger,
      ),
    );
  }
}
