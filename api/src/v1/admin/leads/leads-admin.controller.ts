import { Controller, Get, Patch } from '@nestjs/common';
import {
  leadListInput,
  type LeadView,
  updateLeadInput,
} from '@shared/contracts/leads';
import type { Page } from '@shared/contracts/common';
import type { z } from 'zod';
import {
  type ActorContext,
  CurrentActor,
  IdParam,
  RequireOperator,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { LeadsService } from '../../business/leads/leads.service';
import { profileUserId } from '../../business/stores/store-actor';

/** 運営だけの API。運営でない人には 404 を返す */
@Controller('v1/admin/leads')
export class LeadsAdminController {
  constructor(private readonly leads: LeadsService) {}

  @Get()
  @RequireOperator()
  list(
    @ZodQuery(leadListInput) input: z.output<typeof leadListInput>,
  ): Promise<Page<LeadView>> {
    return this.leads.list(input);
  }

  @Patch(':id')
  @RequireOperator()
  update(
    @IdParam('id') id: string,
    @CurrentActor() actor: ActorContext,
    @ZodBody(updateLeadInput) input: z.output<typeof updateLeadInput>,
  ): Promise<LeadView> {
    return this.leads.update(id, profileUserId(actor), input);
  }
}
