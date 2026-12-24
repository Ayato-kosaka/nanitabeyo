import { Controller, Get } from '@nestjs/common';
import {
  analyticsPeriodInput,
  type AnalyticsPeriodInput,
  type DiscoveryReport,
  type ReservationReport,
  type WeekReport,
  weekReportInput,
} from '@shared/contracts/analytics';
import type { z } from 'zod';
import {
  CurrentStore,
  RequireBusinessPermission,
  type StoreContext,
  ZodQuery,
} from '../../../core/business';
import { DiscoveryReportService } from './discovery-report.service';
import { ReservationReportService } from './reservation-report.service';
import { WeekReportService } from './week-report.service';

/** #2194 分析の 3 画面。売上は、別の権限（analytics:read_sales）がある人にだけ返す */
@Controller('v1/business/stores/:storeId/analytics')
export class AnalyticsController {
  constructor(
    private readonly weeks: WeekReportService,
    private readonly discoveries: DiscoveryReportService,
    private readonly bookings: ReservationReportService,
  ) {}

  @Get('week')
  @RequireBusinessPermission('analytics:read')
  week(
    @CurrentStore() store: StoreContext,
    @ZodQuery(weekReportInput) { to }: z.output<typeof weekReportInput>,
  ): Promise<WeekReport> {
    return this.weeks.read(store, to);
  }

  @Get('discovery')
  @RequireBusinessPermission('analytics:read')
  discovery(
    @CurrentStore() store: StoreContext,
    @ZodQuery(analyticsPeriodInput) period: AnalyticsPeriodInput,
  ): Promise<DiscoveryReport> {
    return this.discoveries.read(store, period);
  }

  @Get('reservations')
  @RequireBusinessPermission('analytics:read')
  reservations(
    @CurrentStore() store: StoreContext,
    @ZodQuery(analyticsPeriodInput) period: AnalyticsPeriodInput,
  ): Promise<ReservationReport> {
    return this.bookings.read(store, period);
  }
}
