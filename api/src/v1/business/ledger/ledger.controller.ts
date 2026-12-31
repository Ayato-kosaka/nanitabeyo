import { Controller, Get, HttpCode, Post } from '@nestjs/common';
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
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { AcceptsUnstorableText } from '../../../core/interceptors/storable-text.interceptor';
import { LedgerReader } from '../../../core/ledger';
import { CalendarService } from './calendar.service';
import { LedgerService } from './ledger.service';

@Controller('v1/business/stores/:storeId')
export class LedgerController {
  constructor(
    private readonly reader: LedgerReader,
    private readonly ledger: LedgerService,
    private readonly calendars: CalendarService,
  ) {}

  @Get('snapshot')
  @RequireBusinessPermission('reservation:read')
  snapshot(
    @CurrentStore() store: StoreContext,
    @ZodQuery(snapshotInput) { date }: z.output<typeof snapshotInput>,
  ): Promise<Snapshot> {
    return this.reader.snapshot(store.storeId, date, store.permissions);
  }

  @Get('changes')
  @RequireBusinessPermission('reservation:read')
  changes(
    @CurrentStore() store: StoreContext,
    @ZodQuery(changesInput) { since }: z.output<typeof changesInput>,
  ): Promise<ChangesPage> {
    return this.reader.changes(store.storeId, since, store.permissions);
  }

  @Get('calendar')
  @RequireBusinessPermission('reservation:read')
  calendar(
    @CurrentStore() store: StoreContext,
    @ZodQuery(calendarInput) { from, to }: z.output<typeof calendarInput>,
  ): Promise<LedgerCalendar> {
    return this.calendars.read(store.storeId, from, to);
  }

  /** いろいろな操作が 1 つの口に来る。権限は LedgerService が操作ごとに見る */
  @Post('mutations')
  @HttpCode(200)
  @AcceptsUnstorableText(
    'その 1 件だけを断る（mutationsInput）。束ごと断ると、後ろの操作が送られない',
  )
  @RequireBusinessPermission('reservation:read')
  mutations(
    @CurrentStore() store: StoreContext,
    @ZodBody(mutationsInput) input: z.output<typeof mutationsInput>,
  ): Promise<MutationsResult> {
    return this.ledger.submit(store, input.mutations);
  }
}
