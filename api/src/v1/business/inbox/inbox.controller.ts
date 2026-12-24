import { Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  assignInboxInput,
  type InboxList,
  type InboxListInput,
  inboxListInput,
  mergeReservationsInput,
  type MergeReservationsInput,
} from '@shared/contracts/inbox';
import type { z } from 'zod';
import {
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { InboxService } from './inbox.service';

@Controller('v1/business/stores/:storeId/inbox')
export class InboxController {
  constructor(private readonly inbox: InboxService) {}

  @Get()
  @RequireBusinessPermission('reservation:read')
  list(
    @CurrentStore() store: StoreContext,
    @ZodQuery(inboxListInput) input: InboxListInput,
  ): Promise<InboxList> {
    return this.inbox.list(store, input);
  }

  @Put(':itemId/assignee')
  @HttpCode(204)
  @RequireBusinessPermission('reservation:write')
  assign(
    @CurrentStore() store: StoreContext,
    @IdParam('itemId') itemId: string,
    @ZodBody(assignInboxInput) input: z.output<typeof assignInboxInput>,
  ): Promise<void> {
    return this.inbox.assign(store, itemId, input.staffId);
  }

  @Post(':itemId/merge')
  @HttpCode(204)
  @RequireBusinessPermission('reservation:cancel')
  merge(
    @CurrentStore() store: StoreContext,
    @IdParam('itemId') itemId: string,
    @ZodBody(mergeReservationsInput) input: MergeReservationsInput,
  ): Promise<void> {
    return this.inbox.merge(store, itemId, input);
  }
}
