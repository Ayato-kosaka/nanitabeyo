import { Controller, Delete, Get, HttpCode, Patch, Post } from '@nestjs/common';
import {
  type CreateHandoverInput,
  createHandoverInput,
  handoverListInput,
  type HandoverNote,
  type HandoverNotes,
  type UpdateHandoverInput,
  updateHandoverInput,
} from '@shared/contracts/booking';
import type { z } from 'zod';
import {
  type ActorContext,
  CurrentActor,
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { HandoverNotesService } from './handover-notes.service';

@Controller('v1/business/stores/:storeId/handover-notes')
export class HandoverNotesController {
  constructor(private readonly notes: HandoverNotesService) {}

  @Get()
  @RequireBusinessPermission('reservation:read')
  list(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodQuery(handoverListInput) { date }: z.output<typeof handoverListInput>,
  ): Promise<HandoverNotes> {
    return this.notes.list(store, actor, date);
  }

  @Post()
  @RequireBusinessPermission('reservation:write')
  create(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(createHandoverInput) input: CreateHandoverInput,
  ): Promise<HandoverNote> {
    return this.notes.create(store, actor, input);
  }

  @Patch(':noteId')
  @RequireBusinessPermission('reservation:write')
  update(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @IdParam('noteId') noteId: string,
    @ZodBody(updateHandoverInput) input: UpdateHandoverInput,
  ): Promise<HandoverNote> {
    return this.notes.update(store, actor, noteId, input);
  }

  @Delete(':noteId')
  @HttpCode(204)
  @RequireBusinessPermission('reservation:write')
  remove(
    @CurrentStore() store: StoreContext,
    @IdParam('noteId') noteId: string,
  ): Promise<void> {
    return this.notes.remove(store, noteId);
  }

  @Post(':noteId/read')
  @HttpCode(200)
  @RequireBusinessPermission('guest:read_sensitive')
  read(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @IdParam('noteId') noteId: string,
  ): Promise<HandoverNote> {
    return this.notes.read(store, actor, noteId);
  }
}
