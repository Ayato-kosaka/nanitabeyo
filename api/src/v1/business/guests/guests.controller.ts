import { Controller, Get, HttpCode, Patch, Post, Put } from '@nestjs/common';
import {
  type BlockGuestInput,
  blockGuestInput,
  type CreateGuestInput,
  createGuestInput,
  type EraseGuestResult,
  eraseGuestInput,
  type GuestContact,
  type GuestDetail,
  type GuestList,
  type GuestListInput,
  guestListInput,
  type GuestLookup,
  type GuestLookupInput,
  guestLookupInput,
  type GuestVisits,
  guestVisitsInput,
  mergeGuestInput,
  type UpdateGuestInput,
  updateGuestInput,
} from '@shared/contracts/guests';
import type { z } from 'zod';
import {
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { GuestChangesService } from './guest-changes.service';
import { GuestEraserService } from './guest-eraser.service';
import { GuestsService } from './guests.service';

type MergeInput = z.output<typeof mergeGuestInput>;

@Controller('v1/business/stores/:storeId/guests')
export class GuestsController {
  constructor(
    private readonly guests: GuestsService,
    private readonly changes: GuestChangesService,
    private readonly eraser: GuestEraserService,
  ) {}

  @Get()
  @RequireBusinessPermission('guest:read')
  list(
    @CurrentStore() store: StoreContext,
    @ZodQuery(guestListInput) input: GuestListInput,
  ): Promise<GuestList> {
    return this.guests.list(store, input);
  }

  @Get('lookup')
  @RequireBusinessPermission('guest:read')
  lookup(
    @CurrentStore() store: StoreContext,
    @ZodQuery(guestLookupInput) input: GuestLookupInput,
  ): Promise<GuestLookup> {
    return this.guests.lookup(store, input);
  }

  @Get(':guestId')
  @RequireBusinessPermission('guest:read')
  detail(
    @CurrentStore() store: StoreContext,
    @IdParam('guestId') guestId: string,
  ): Promise<GuestDetail> {
    return this.guests.detail(store, guestId);
  }

  @Get(':guestId/visits')
  @RequireBusinessPermission('guest:read')
  visits(
    @CurrentStore() store: StoreContext,
    @IdParam('guestId') guestId: string,
    @ZodQuery(guestVisitsInput) page: z.output<typeof guestVisitsInput>,
  ): Promise<GuestVisits> {
    return this.guests.visits(store, guestId, page);
  }

  /** 見た記録を残すので GET にしない */
  @Post(':guestId/contact')
  @HttpCode(200)
  @RequireBusinessPermission('guest:read_contact')
  contact(
    @CurrentStore() store: StoreContext,
    @IdParam('guestId') guestId: string,
  ): Promise<GuestContact> {
    return this.guests.contact(store, guestId);
  }

  @Post()
  @RequireBusinessPermission('guest:write')
  async create(
    @CurrentStore() store: StoreContext,
    @ZodBody(createGuestInput) input: CreateGuestInput,
  ): Promise<GuestDetail> {
    await this.changes.create(store, input);
    return this.guests.detail(store, input.id);
  }

  @Patch(':guestId')
  @RequireBusinessPermission('guest:write')
  async update(
    @CurrentStore() store: StoreContext,
    @IdParam('guestId') guestId: string,
    @ZodBody(updateGuestInput) input: UpdateGuestInput,
  ): Promise<GuestDetail> {
    await this.changes.update(store, guestId, input);
    return this.guests.detail(store, guestId);
  }

  @Put(':guestId/block')
  @RequireBusinessPermission('guest:block')
  async block(
    @CurrentStore() store: StoreContext,
    @IdParam('guestId') guestId: string,
    @ZodBody(blockGuestInput) input: BlockGuestInput,
  ): Promise<GuestDetail> {
    await this.changes.block(store, guestId, input);
    return this.guests.detail(store, guestId);
  }

  @Post(':guestId/merge')
  @HttpCode(200)
  @RequireBusinessPermission('guest:merge')
  async merge(
    @CurrentStore() store: StoreContext,
    @IdParam('guestId') guestId: string,
    @ZodBody(mergeGuestInput) { otherGuestId }: MergeInput,
  ): Promise<GuestDetail> {
    await this.changes.merge(store, guestId, otherGuestId);
    return this.guests.detail(store, guestId);
  }

  @Post(':guestId/split')
  @HttpCode(200)
  @RequireBusinessPermission('guest:merge')
  async split(
    @CurrentStore() store: StoreContext,
    @IdParam('guestId') guestId: string,
    @ZodBody(mergeGuestInput) { otherGuestId }: MergeInput,
  ): Promise<GuestDetail> {
    await this.changes.split(store, guestId, otherGuestId);
    return this.guests.detail(store, guestId);
  }

  @Post(':guestId/erase')
  @HttpCode(200)
  @RequireBusinessPermission('guest:erase')
  erase(
    @CurrentStore() store: StoreContext,
    @IdParam('guestId') guestId: string,
    @ZodBody(eraseGuestInput) { confirmName }: z.output<typeof eraseGuestInput>,
  ): Promise<EraseGuestResult> {
    return this.eraser.erase(store, guestId, confirmName);
  }
}
