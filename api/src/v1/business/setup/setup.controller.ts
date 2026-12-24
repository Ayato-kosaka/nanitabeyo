import { Controller, Delete, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  type AgreementDocument,
  agreementInput,
  alertContactInput,
  type AlertContactResult,
  confirmCodeInput,
  setupReceptionInput,
  setupSeatsInput,
  setupStepInput,
  type SetupStatus,
  type TrialReservation,
} from '@shared/contracts/stores';
import type { z } from 'zod';
import {
  type ActorContext,
  CurrentActor,
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  type StoreContext,
  ThrottleAuth,
  ZodBody,
} from '../../../core/business';
import { SetupService } from './setup.service';

@Controller('v1/business/stores/:storeId/setup')
export class SetupController {
  constructor(private readonly setup: SetupService) {}

  @Get()
  @RequireBusinessPermission('booking_settings:write')
  read(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
  ): Promise<SetupStatus> {
    return this.setup.read(store, actor);
  }

  @Put('steps')
  @HttpCode(204)
  @RequireBusinessPermission('booking_settings:write')
  saveStep(
    @CurrentStore() store: StoreContext,
    @ZodBody(setupStepInput) input: z.output<typeof setupStepInput>,
  ): Promise<void> {
    return this.setup.saveStep(store, input);
  }

  @Get('agreements')
  @RequireBusinessPermission('booking_settings:write')
  readAgreements(
    @CurrentStore() store: StoreContext,
  ): Promise<AgreementDocument[]> {
    return this.setup.readAgreements(store);
  }

  @Post('agreements')
  @HttpCode(204)
  @RequireBusinessPermission('agreement:sign', { allow: ['member'] })
  agree(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(agreementInput) input: z.output<typeof agreementInput>,
  ): Promise<void> {
    return this.setup.agree(store, actor, input);
  }

  @Post('seats')
  @HttpCode(204)
  @RequireBusinessPermission('floor:write')
  createSeats(
    @CurrentStore() store: StoreContext,
    @ZodBody(setupSeatsInput) input: z.output<typeof setupSeatsInput>,
  ): Promise<void> {
    return this.setup.createSeats(store, input);
  }

  @Post('reception')
  @HttpCode(204)
  @RequireBusinessPermission('booking_settings:write')
  saveReception(
    @CurrentStore() store: StoreContext,
    @ZodBody(setupReceptionInput) input: z.output<typeof setupReceptionInput>,
  ): Promise<void> {
    return this.setup.saveReception(store, input);
  }

  @Post('contacts')
  @ThrottleAuth()
  @RequireBusinessPermission('booking_settings:write', { allow: ['member'] })
  addContact(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(alertContactInput) { email }: z.output<typeof alertContactInput>,
  ): Promise<AlertContactResult> {
    return this.setup.addContact(store, actor, email);
  }

  @Post('contacts/:contactId/code')
  @HttpCode(204)
  @ThrottleAuth()
  @RequireBusinessPermission('booking_settings:write', { allow: ['member'] })
  confirmContact(
    @CurrentStore() store: StoreContext,
    @IdParam('contactId') id: string,
    @ZodBody(confirmCodeInput) { code }: z.output<typeof confirmCodeInput>,
  ): Promise<void> {
    return this.setup.confirmContact(store, id, code);
  }

  @Delete('contacts/:contactId')
  @HttpCode(204)
  @RequireBusinessPermission('booking_settings:write', { allow: ['member'] })
  removeContact(
    @CurrentStore() store: StoreContext,
    @IdParam('contactId') id: string,
  ): Promise<void> {
    return this.setup.removeContact(store, id);
  }

  @Post('trial')
  @RequireBusinessPermission('booking_settings:write')
  createTrial(@CurrentStore() store: StoreContext): Promise<TrialReservation> {
    return this.setup.createTrial(store);
  }

  @Delete('trial')
  @HttpCode(204)
  @RequireBusinessPermission('booking_settings:write')
  removeTrial(@CurrentStore() store: StoreContext): Promise<void> {
    return this.setup.removeTrial(store);
  }

  @Post('publish')
  @HttpCode(204)
  @RequireBusinessPermission('store:publish')
  publish(@CurrentStore() store: StoreContext): Promise<void> {
    return this.setup.publish(store);
  }
}
