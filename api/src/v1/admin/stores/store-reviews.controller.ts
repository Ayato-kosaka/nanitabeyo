import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  type ChangeRequestReview,
  disputeDecisionInput,
  type DisputeReview,
  reviewDecisionInput,
  reviewListInput,
  type VerificationReview,
} from '@shared/contracts/stores';
import type { z } from 'zod';
import {
  type ActorContext,
  CurrentActor,
  IdParam,
  RequireOperator,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { StoreReviewsService } from './store-reviews.service';

type ListInput = z.output<typeof reviewListInput>;

/**
 * 運営だけの口。⚠️ 起動時の «鍵の付け忘れ» の検査は /v1/admin を見ないので、1 つずつ必ず付ける。
 * 運営でない人には 404 を返す（口があることを教えない）。
 */
@Controller('v1/admin')
export class StoreReviewsController {
  constructor(private readonly reviews: StoreReviewsService) {}

  @Get('verifications')
  @RequireOperator()
  verifications(
    @ZodQuery(reviewListInput) input: ListInput,
  ): Promise<VerificationReview[]> {
    return this.reviews.verifications(input);
  }

  @Get('verifications/:id/document')
  @RequireOperator()
  openDocument(@IdParam('id') id: string): Promise<{ url: string }> {
    return this.reviews.openDocument(id);
  }

  @Post('verifications/:id/decision')
  @HttpCode(204)
  @RequireOperator()
  decideVerification(
    @IdParam('id') id: string,
    @CurrentActor() actor: ActorContext,
    @ZodBody(reviewDecisionInput) input: z.output<typeof reviewDecisionInput>,
  ): Promise<void> {
    return this.reviews.decideVerification(id, actor, input);
  }

  @Get('change-requests')
  @RequireOperator()
  changeRequests(
    @ZodQuery(reviewListInput) input: ListInput,
  ): Promise<ChangeRequestReview[]> {
    return this.reviews.changeRequests(input);
  }

  @Post('change-requests/:id/decision')
  @HttpCode(204)
  @RequireOperator()
  decideChange(
    @IdParam('id') id: string,
    @CurrentActor() actor: ActorContext,
    @ZodBody(reviewDecisionInput) input: z.output<typeof reviewDecisionInput>,
  ): Promise<void> {
    return this.reviews.decideChange(id, actor, input);
  }

  @Get('disputes')
  @RequireOperator()
  disputes(
    @ZodQuery(reviewListInput) input: ListInput,
  ): Promise<DisputeReview[]> {
    return this.reviews.disputes(input);
  }

  /** 持ち主を移す決定は、前の店の予約の受付まで止めるので admin だけ */
  @Post('disputes/:id/decision')
  @HttpCode(204)
  @RequireOperator('admin')
  decideDispute(
    @IdParam('id') id: string,
    @CurrentActor() actor: ActorContext,
    @ZodBody(disputeDecisionInput) input: z.output<typeof disputeDecisionInput>,
  ): Promise<void> {
    return this.reviews.decideDispute(id, actor, input);
  }
}
