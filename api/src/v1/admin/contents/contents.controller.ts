import { Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { type Page, pageInput } from '@shared/contracts/common';
import {
  contentReportDecisionInput,
  OPS_CONTENT_KINDS,
  type OpsContent,
  type OpsContentKind,
  type OpsContentReport,
  type OpsContentStop,
  opsContentInput,
  opsQueueInput,
  type OpsStoreReport,
  storeReportDecisionInput,
  unpublishInput,
} from '@shared/contracts/ops';
import type { z } from 'zod';
import {
  type ActorContext,
  CurrentActor,
  IdParam,
  notFound,
  RequireOperator,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { ContentsService } from './contents.service';

type QueueInput = z.output<typeof opsQueueInput>;

/** #2194 運営による掲載内容の審査 */
@Controller('v1/admin')
export class ContentsController {
  constructor(private readonly contents: ContentsService) {}

  @Get('contents')
  @RequireOperator()
  published(
    @ZodQuery(opsContentInput) input: z.output<typeof opsContentInput>,
  ): Promise<Page<OpsContent>> {
    return this.contents.published(input);
  }

  @Post('contents/:kind/:id/unpublish')
  @HttpCode(204)
  @RequireOperator()
  unpublish(
    @Param('kind') kind: string,
    @IdParam('id') id: string,
    @CurrentActor() actor: ActorContext,
    @ZodBody(unpublishInput) { reason }: z.output<typeof unpublishInput>,
  ): Promise<void> {
    if (!isContentKind(kind)) throw notFound('NOT_FOUND');
    return this.contents.unpublish(kind, id, actor, reason);
  }

  @Get('content-stops')
  @RequireOperator()
  stops(
    @ZodQuery(pageInput) input: z.output<typeof pageInput>,
  ): Promise<Page<OpsContentStop>> {
    return this.contents.stops(input);
  }

  @Delete('content-stops/:id')
  @HttpCode(204)
  @RequireOperator()
  liftStop(
    @IdParam('id') id: string,
    @CurrentActor() actor: ActorContext,
  ): Promise<void> {
    return this.contents.liftStop(id, actor);
  }

  @Get('store-reports')
  @RequireOperator()
  storeReports(
    @ZodQuery(opsQueueInput) input: QueueInput,
  ): Promise<OpsStoreReport[]> {
    return this.contents.storeReports(input);
  }

  @Post('store-reports/:id/decision')
  @HttpCode(204)
  @RequireOperator()
  decideStoreReport(
    @IdParam('id') id: string,
    @CurrentActor() actor: ActorContext,
    @ZodBody(storeReportDecisionInput)
    input: z.output<typeof storeReportDecisionInput>,
  ): Promise<void> {
    return this.contents.decideStoreReport(id, actor, input);
  }

  @Get('content-reports')
  @RequireOperator()
  contentReports(
    @ZodQuery(opsQueueInput) input: QueueInput,
  ): Promise<OpsContentReport[]> {
    return this.contents.contentReports(input);
  }

  @Post('content-reports/:id/decision')
  @HttpCode(204)
  @RequireOperator()
  decideContentReport(
    @IdParam('id') id: string,
    @CurrentActor() actor: ActorContext,
    @ZodBody(contentReportDecisionInput)
    input: z.output<typeof contentReportDecisionInput>,
  ): Promise<void> {
    return this.contents.decideContentReport(id, actor, input);
  }
}

const isContentKind = (value: string): value is OpsContentKind =>
  (OPS_CONTENT_KINDS as readonly string[]).includes(value);
