import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  type AdminCampaignDetail,
  type AdminCampaignList,
  adminCampaignListInput,
  campaignReviewInput,
  type PayoutBatches,
} from '@shared/contracts/ads';
import type { z } from 'zod';
import {
  type ActorContext,
  CurrentActor,
  IdParam,
  RequireOperator,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { AdsReviewService } from '../../business/ads/ads-review.service';
import { PayoutsService } from '../../business/ads/payouts.service';

/** #2197 運営の «投稿の募集» の API。金額が動く確定と承認は、管理者だけ */
@Controller('v1/admin/ads')
export class AdsAdminController {
  constructor(
    private readonly reviews: AdsReviewService,
    private readonly payouts: PayoutsService,
  ) {}

  @Get('campaigns')
  @RequireOperator()
  list(
    @ZodQuery(adminCampaignListInput)
    input: z.output<typeof adminCampaignListInput>,
  ): Promise<AdminCampaignList> {
    return this.reviews.list(input);
  }

  @Get('campaigns/:id')
  @RequireOperator()
  read(@IdParam('id') id: string): Promise<AdminCampaignDetail> {
    return this.reviews.read(id);
  }

  @Post('campaigns/:id/review')
  @HttpCode(200)
  @RequireOperator()
  review(
    @IdParam('id') id: string,
    @CurrentActor() actor: ActorContext,
    @ZodBody(campaignReviewInput) input: z.output<typeof campaignReviewInput>,
  ): Promise<AdminCampaignDetail> {
    return this.reviews.review(id, input, actor);
  }

  @Post('campaigns/:id/outcomes/:outcomeId/remove')
  @HttpCode(200)
  @RequireOperator()
  remove(
    @IdParam('id') id: string,
    @IdParam('outcomeId') outcomeId: string,
  ): Promise<AdminCampaignDetail> {
    return this.reviews.setOutcome(id, outcomeId, true);
  }

  @Post('campaigns/:id/outcomes/:outcomeId/restore')
  @HttpCode(200)
  @RequireOperator()
  restore(
    @IdParam('id') id: string,
    @IdParam('outcomeId') outcomeId: string,
  ): Promise<AdminCampaignDetail> {
    return this.reviews.setOutcome(id, outcomeId, false);
  }

  @Post('campaigns/:id/settle')
  @HttpCode(200)
  @RequireOperator('admin')
  settle(
    @IdParam('id') id: string,
    @CurrentActor() actor: ActorContext,
  ): Promise<AdminCampaignDetail> {
    return this.reviews.settle(id, actor);
  }

  @Get('payouts')
  @RequireOperator()
  listPayouts(): Promise<PayoutBatches> {
    return this.payouts.list();
  }

  @Post('payouts/:id/approve')
  @HttpCode(200)
  @RequireOperator('admin')
  approve(
    @IdParam('id') id: string,
    @CurrentActor() actor: ActorContext,
  ): Promise<PayoutBatches> {
    return this.payouts.approve(id, actor);
  }
}
