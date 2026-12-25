import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import {
  type DeclinedRecord,
  type RecordDeclinedInput,
  recordDeclinedInput,
  type ReservationDetail,
  reservationEventsInput,
  type ReservationHistory,
} from '@shared/contracts/booking';
import {
  type CreateGuestInput,
  createGuestInput,
  type GuestContact,
  type GuestDetail,
  type GuestLookup,
  type GuestLookupInput,
  guestLookupInput,
  type GuestVisits,
  guestVisitsInput,
  type UpdateGuestInput,
  updateGuestInput,
} from '@shared/contracts/guests';
import {
  calendarInput,
  type ChangesPage,
  changesInput,
  type LedgerCalendar,
  mutationsInput,
  type MutationsResult,
  type Snapshot,
  snapshotInput,
} from '@shared/contracts/ledger';
import type { z } from 'zod';
import {
  CurrentStore,
  IdParam,
  type StoreContext,
  ZodBody,
  ZodQuery,
} from '../../core/business';
import { LedgerReader } from '../../core/ledger';
import { ReservationsService } from '../business/booking/reservations.service';
import { StoreAvailabilityService } from '../business/booking/store-availability.service';
import { GuestChangesService } from '../business/guests/guest-changes.service';
import { GuestsService } from '../business/guests/guests.service';
import { CalendarService } from '../business/ledger/calendar.service';
import { LedgerService } from '../business/ledger/ledger.service';
import { EmbedRoute } from './embed-session.guard';

/**
 * #2194 POS の画面の中の台帳が使う API。店舗向けの API（/v1/business/stores/:storeId）と同じ形・同じ処理で、
 * 開けるものだけをここに並べる。
 */
@Controller('v1/partner/embed/stores/:storeId')
export class EmbedStoreController {
  constructor(
    private readonly reader: LedgerReader,
    private readonly ledger: LedgerService,
    private readonly calendars: CalendarService,
    private readonly bookings: ReservationsService,
    private readonly availability: StoreAvailabilityService,
    private readonly guests: GuestsService,
    private readonly guestChanges: GuestChangesService,
  ) {}

  @Get('snapshot')
  @EmbedRoute('reservation:read')
  snapshot(
    @CurrentStore() store: StoreContext,
    @ZodQuery(snapshotInput) { date }: z.output<typeof snapshotInput>,
  ): Promise<Snapshot> {
    return this.reader.snapshot(store.storeId, date, store.permissions);
  }

  @Get('changes')
  @EmbedRoute('reservation:read')
  changes(
    @CurrentStore() store: StoreContext,
    @ZodQuery(changesInput) { since }: z.output<typeof changesInput>,
  ): Promise<ChangesPage> {
    return this.reader.changes(store.storeId, since, store.permissions);
  }

  @Get('calendar')
  @EmbedRoute('reservation:read')
  calendar(
    @CurrentStore() store: StoreContext,
    @ZodQuery(calendarInput) { from, to }: z.output<typeof calendarInput>,
  ): Promise<LedgerCalendar> {
    return this.calendars.read(store.storeId, from, to);
  }

  /** 権限は LedgerService が操作ごとに見る */
  @Post('mutations')
  @HttpCode(200)
  @EmbedRoute('reservation:read')
  mutations(
    @CurrentStore() store: StoreContext,
    @ZodBody(mutationsInput) input: z.output<typeof mutationsInput>,
  ): Promise<MutationsResult> {
    return this.ledger.submit(store, input.mutations);
  }

  @Get('reservations/:id')
  @EmbedRoute('reservation:read')
  reservation(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
  ): Promise<ReservationDetail> {
    return this.bookings.detail(store, id);
  }

  @Get('reservations/:id/events')
  @EmbedRoute('reservation:read')
  history(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
    @ZodQuery(reservationEventsInput)
    page: z.output<typeof reservationEventsInput>,
  ): Promise<ReservationHistory> {
    return this.bookings.events(store, id, page);
  }

  /** #2303 予約の登録画面から記録する、お断り */
  @Post('declined-requests')
  @HttpCode(200)
  @EmbedRoute('reservation:write')
  recordDeclined(
    @CurrentStore() store: StoreContext,
    @ZodBody(recordDeclinedInput) input: RecordDeclinedInput,
  ): Promise<DeclinedRecord> {
    return this.availability.recordDeclined(store, input);
  }

  @Delete('declined-requests/:id')
  @HttpCode(204)
  @EmbedRoute('reservation:write')
  cancelDeclined(
    @CurrentStore() store: StoreContext,
    @IdParam('id') id: string,
  ): Promise<void> {
    return this.availability.cancelDeclined(store, id);
  }

  @Get('guests/lookup')
  @EmbedRoute('guest:read')
  lookup(
    @CurrentStore() store: StoreContext,
    @ZodQuery(guestLookupInput) input: GuestLookupInput,
  ): Promise<GuestLookup> {
    return this.guests.lookup(store, input);
  }

  @Get('guests/:guestId')
  @EmbedRoute('guest:read')
  guest(
    @CurrentStore() store: StoreContext,
    @IdParam('guestId') guestId: string,
  ): Promise<GuestDetail> {
    return this.guests.detail(store, guestId);
  }

  @Get('guests/:guestId/visits')
  @EmbedRoute('guest:read')
  visits(
    @CurrentStore() store: StoreContext,
    @IdParam('guestId') guestId: string,
    @ZodQuery(guestVisitsInput) page: z.output<typeof guestVisitsInput>,
  ): Promise<GuestVisits> {
    return this.guests.visits(store, guestId, page);
  }

  @Post('guests/:guestId/contact')
  @HttpCode(200)
  @EmbedRoute('guest:read_contact')
  contact(
    @CurrentStore() store: StoreContext,
    @IdParam('guestId') guestId: string,
  ): Promise<GuestContact> {
    return this.guests.contact(store, guestId);
  }

  @Post('guests')
  @EmbedRoute('guest:write')
  async createGuest(
    @CurrentStore() store: StoreContext,
    @ZodBody(createGuestInput) input: CreateGuestInput,
  ): Promise<GuestDetail> {
    await this.guestChanges.create(store, input);
    return this.guests.detail(store, input.id);
  }

  @Patch('guests/:guestId')
  @EmbedRoute('guest:write')
  async updateGuest(
    @CurrentStore() store: StoreContext,
    @IdParam('guestId') guestId: string,
    @ZodBody(updateGuestInput) input: UpdateGuestInput,
  ): Promise<GuestDetail> {
    await this.guestChanges.update(store, guestId, input);
    return this.guests.detail(store, guestId);
  }
}
