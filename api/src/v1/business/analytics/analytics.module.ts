import { Module, type OnModuleInit } from '@nestjs/common';
import { AuthModule } from '../../../core/auth/auth.module';
import { LedgerCoreModule, OutboxRegistry } from '../../../core/ledger';
import { LoggerModule } from '../../../core/logger/logger.module';
import { StorageModule } from '../../../core/storage/storage.module';
import { AnalyticsController } from './analytics.controller';
import { DayReportService } from './day-report.service';
import { DiscoveryReportService } from './discovery-report.service';
import { MetricsRollup } from './metrics-rollup.service';
import { MovedSeats } from './moved-seats.service';
import { recordOutcomes } from './outcome-recorder';
import { ReservationFactsService } from './reservation-facts.service';
import { ReservationReportService } from './reservation-report.service';
import { StoreActionsController } from './store-actions.controller';
import { StoreActionsService } from './store-actions.service';
import { StoreHomeController } from './store-home.controller';
import { StoreHomeService } from './store-home.service';
import { WeekReportService } from './week-report.service';

/** #2194 計測（行動・予約・来店）と、分析の画面 */
@Module({
  imports: [AuthModule, LedgerCoreModule, LoggerModule, StorageModule],
  controllers: [AnalyticsController, StoreActionsController, StoreHomeController],
  providers: [
    WeekReportService,
    DiscoveryReportService,
    ReservationFactsService,
    ReservationReportService,
    DayReportService,
    MetricsRollup,
    MovedSeats,
    StoreActionsService,
    StoreHomeService,
  ],
  exports: [MetricsRollup],
})
export class AnalyticsModule implements OnModuleInit {
  constructor(private readonly outbox: OutboxRegistry) {}

  onModuleInit(): void {
    this.outbox.plan(recordOutcomes);
  }
}
