import { Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  type AdjustmentInput,
  adjustmentInput,
  type BillingAdmin,
  type ContractInput,
  contractInput,
  type ContractList,
  contractListInput,
  visitDecisionInput,
} from '@shared/contracts/billing';
import type { z } from 'zod';
import {
  type ActorContext,
  CurrentActor,
  IdParam,
  RequireOperator,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { BillingAdminService } from '../../business/billing/billing-admin.service';

/** #2197 運営の利用料の API。金額と契約を変える操作は、管理者だけ */
@Controller('v1/admin/billing')
export class BillingAdminController {
  constructor(private readonly billing: BillingAdminService) {}

  @Get()
  @RequireOperator()
  overview(): Promise<BillingAdmin> {
    return this.billing.overview();
  }

  @Post('visits/:useId/decision')
  @HttpCode(204)
  @RequireOperator()
  decideVisit(
    @IdParam('useId') useId: string,
    @CurrentActor() actor: ActorContext,
    @ZodBody(visitDecisionInput) input: z.output<typeof visitDecisionInput>,
  ): Promise<void> {
    return this.billing.decideVisit(useId, input.isApproved, actor);
  }

  @Get('contracts')
  @RequireOperator()
  contracts(
    @ZodQuery(contractListInput) input: z.output<typeof contractListInput>,
  ): Promise<ContractList> {
    return this.billing.contracts(input);
  }

  @Put('stores/:storeId/contract')
  @HttpCode(204)
  @RequireOperator('admin')
  setContract(
    @IdParam('storeId') storeId: string,
    @ZodBody(contractInput) input: ContractInput,
  ): Promise<void> {
    return this.billing.setContract(storeId, input);
  }

  @Post('stores/:storeId/adjustments')
  @HttpCode(204)
  @RequireOperator('admin')
  adjust(
    @IdParam('storeId') storeId: string,
    @CurrentActor() actor: ActorContext,
    @ZodBody(adjustmentInput) input: AdjustmentInput,
  ): Promise<void> {
    return this.billing.adjust(storeId, input, actor);
  }
}
