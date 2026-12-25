import { Controller, Delete, Get, HttpCode, Post } from '@nestjs/common';
import {
  attendanceInput,
  type AttendanceOutlook,
  type AvailabilityInput,
  availabilityInput,
  type DeclinedEntries,
  declinedEntriesInput,
  declinedInput,
  type DeclinedRecord,
  type DeclinedSummary,
  type MovePlan,
  type MovePlanInput,
  movePlanInput,
  type RecordDeclinedInput,
  recordDeclinedInput,
  type ReservationDetail,
  reservationEventsInput,
  type ReservationHistory,
  type ReservationList,
  type ReservationListInput,
  reservationListInput,
  type StoreAvailability,
} from '@shared/contracts/booking';
import type { z } from 'zod';
import {
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { AttendanceService } from './attendance.service';
import { ReservationsService } from './reservations.service';
import { StoreAvailabilityService } from './store-availability.service';

/** 予約の作成・変更は台帳の操作（`POST .../mutations`）。ここは日をまたいで読む口と、動かす前の案 */
@Controller('v1/business/stores/:storeId')
export class ReservationsController {
  constructor(
    private readonly reservations: ReservationsService,
    private readonly availability: StoreAvailabilityService,
    private readonly attendance: AttendanceService,
  ) {}

  @Get('reservations')
  @RequireBusinessPermission('reservation:read')
  list(
    @CurrentStore() store: StoreContext,
    @ZodQuery(reservationListInput) input: ReservationListInput,
  ): Promise<ReservationList> {
    return this.reservations.list(store, input);
  }

  @Post('reservations/move-plan')
  @HttpCode(200)
  @RequireBusinessPermission('seating:write')
  movePlan(
    @CurrentStore() store: StoreContext,
    @ZodBody(movePlanInput) input: MovePlanInput,
  ): Promise<MovePlan> {
    return this.availability.movePlan(store, input);
  }

  @Get('reservations/attendance')
  @RequireBusinessPermission('reservation:read')
  outlook(
    @CurrentStore() store: StoreContext,
    @ZodQuery(attendanceInput) { date }: z.output<typeof attendanceInput>,
  ): Promise<AttendanceOutlook> {
    return this.attendance.outlook(store, date);
  }

  @Get('reservations/:id')
  @RequireBusinessPermission('reservation:read')
  detail(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
  ): Promise<ReservationDetail> {
    return this.reservations.detail(store, id);
  }

  @Get('reservations/:id/events')
  @RequireBusinessPermission('reservation:read')
  events(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
    @ZodQuery(reservationEventsInput)
    page: z.output<typeof reservationEventsInput>,
  ): Promise<ReservationHistory> {
    return this.reservations.events(store, id, page);
  }

  @Get('availability')
  @RequireBusinessPermission('reservation:read')
  slots(
    @CurrentStore() store: StoreContext,
    @ZodQuery(availabilityInput) input: AvailabilityInput,
  ): Promise<StoreAvailability> {
    return this.availability.find(store, input);
  }

  @Post('declined-requests')
  @HttpCode(200)
  @RequireBusinessPermission('reservation:write')
  recordDeclined(
    @CurrentStore() store: StoreContext,
    @ZodBody(recordDeclinedInput) input: RecordDeclinedInput,
  ): Promise<DeclinedRecord> {
    return this.availability.recordDeclined(store, input);
  }

  @Delete('declined-requests/:id')
  @HttpCode(204)
  @RequireBusinessPermission('reservation:write')
  cancelDeclined(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
  ): Promise<void> {
    return this.availability.cancelDeclined(store, id);
  }

  /** #2303 日報から開く、その日のお断りの記録 */
  @Get('declined-requests/records')
  @RequireBusinessPermission('reservation:read')
  declinedEntries(
    @CurrentStore() store: StoreContext,
    @ZodQuery(declinedEntriesInput)
    { date }: z.output<typeof declinedEntriesInput>,
  ): Promise<DeclinedEntries> {
    return this.availability.declinedEntries(store, date);
  }

  @Get('declined-requests')
  @RequireBusinessPermission('reservation:read')
  declined(
    @CurrentStore() store: StoreContext,
    @ZodQuery(declinedInput) range: z.output<typeof declinedInput>,
  ): Promise<DeclinedSummary> {
    return this.availability.declined(store, range);
  }
}
