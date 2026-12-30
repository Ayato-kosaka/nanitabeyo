import { Controller, Get } from '@nestjs/common';
import {
  type DayReport,
  dayReportInput,
  type DayReportInput,
  type DiscoveryReport,
  discoveryReportInput,
  type DiscoveryReportInput,
  type ReservationReport,
  reservationReportInput,
  type ReservationReportInput,
  type WeekReport,
  weekReportInput,
  type WeekReportInput,
} from '@shared/contracts/analytics';
import {
  CurrentStore,
  RequireBusinessPermission,
  type StoreContext,
  ZodQuery,
} from '../../../core/business';
import { DayReportService } from './day-report.service';
import { DiscoveryReportService } from './discovery-report.service';
import { ReservationReportService } from './reservation-report.service';
import { WeekReportService } from './week-report.service';

/** #2194 分析の 3 画面と日報。売上は、別の権限（analytics:read_sales）がある人にだけ返す */
@Controller('v1/business/stores/:storeId/analytics')
export class AnalyticsController {
  constructor(
    private readonly weeks: WeekReportService,
    private readonly discoveries: DiscoveryReportService,
    private readonly bookings: ReservationReportService,
    private readonly days: DayReportService,
  ) {}

  @Get('week')
  @RequireBusinessPermission('analytics:read')
  week(
    @CurrentStore() store: StoreContext,
    @ZodQuery(weekReportInput) input: WeekReportInput,
  ): Promise<WeekReport> {
    return this.weeks.read(store, input);
  }

  @Get('discovery')
  @RequireBusinessPermission('analytics:read')
  discovery(
    @CurrentStore() store: StoreContext,
    @ZodQuery(discoveryReportInput) input: DiscoveryReportInput,
  ): Promise<DiscoveryReport> {
    return this.discoveries.read(store, input);
  }

  @Get('reservations')
  @RequireBusinessPermission('analytics:read')
  reservations(
    @CurrentStore() store: StoreContext,
    @ZodQuery(reservationReportInput) input: ReservationReportInput,
  ): Promise<ReservationReport> {
    return this.bookings.read(store, input);
  }

  @Get('day')
  @RequireBusinessPermission('analytics:read')
  day(
    @CurrentStore() store: StoreContext,
    @ZodQuery(dayReportInput) input: DayReportInput,
  ): Promise<DayReport> {
    return this.days.read(store, input);
  }
}
