import { Controller, HttpCode, Post } from '@nestjs/common';
import { createLeadInput, type LeadAccepted } from '@shared/contracts/leads';
import type { z } from 'zod';
import {
  PublicBusinessRoute,
  ThrottleGuestWrite,
  ZodBody,
} from '../../../core/business';
import { LeadsService } from './leads.service';

@Controller('v1/business/leads')
export class LeadsController {
  constructor(private readonly leads: LeadsService) {}

  @Post()
  @HttpCode(202)
  @ThrottleGuestWrite()
  @PublicBusinessRoute('利用開始前の店舗が、サイトから申し込む')
  async create(
    @ZodBody(createLeadInput) input: z.output<typeof createLeadInput>,
  ): Promise<LeadAccepted> {
    await this.leads.receive(input);
    return { accepted: true };
  }
}
