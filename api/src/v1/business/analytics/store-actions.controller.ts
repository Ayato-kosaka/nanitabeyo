import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { storeActionInput } from '@shared/contracts/analytics';
import type { z } from 'zod';
import { AuthAnonGuard } from '../../../core/auth/auth.guard';
import type { RequestUser } from '../../../core/auth/auth.types';
import { CurrentUser } from '../../../core/auth/current-user.decorator';
import { IdParam, ThrottleGuest, ZodBody } from '../../../core/business';
import { StoreActionsService } from './store-actions.service';

/** #2194 一般向けのアプリが、店のページで起きたことを送る API */
@Controller('v1/restaurants/:id/actions')
@UseGuards(AuthAnonGuard)
export class StoreActionsController {
  constructor(private readonly actions: StoreActionsService) {}

  @Post()
  @HttpCode(204)
  @ThrottleGuest()
  record(
    @IdParam('id') id: string,
    @ZodBody(storeActionInput) input: z.output<typeof storeActionInput>,
    @CurrentUser() user: RequestUser,
  ): Promise<void> {
    return this.actions.record(id, input, user.id);
  }
}
