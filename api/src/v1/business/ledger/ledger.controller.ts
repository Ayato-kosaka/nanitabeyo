import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  type ChangesPage,
  changesInput,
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
import { LedgerReader } from '../../../core/ledger';
import { LedgerService } from './ledger.service';

@Controller('v1/business/stores/:storeId')
export class LedgerController {
  constructor(
    private readonly reader: LedgerReader,
    private readonly ledger: LedgerService,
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

  /** いろいろな操作が 1 つの口に来る。権限は LedgerService が操作ごとに見る */
  @Post('mutations')
  @HttpCode(200)
  @RequireBusinessPermission('reservation:read')
  mutations(
    @CurrentStore() store: StoreContext,
    @ZodBody(mutationsInput) input: z.output<typeof mutationsInput>,
  ): Promise<MutationsResult> {
    return this.ledger.submit(store, input.mutations);
  }
}
