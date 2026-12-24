import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseEnumPipe,
  Post,
  Put,
} from '@nestjs/common';
import {
  answerReportInput,
  flagInput,
  replyInput,
  type StoreReply,
  type StoreReport,
  type StoreReportList,
  VOICE_KINDS,
  type VoiceKind,
  type VoicePage,
  voicesInput,
  type VoiceSummary,
} from '@shared/contracts/voices';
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
import { StoreReportsService } from './store-reports.service';
import { VoicesService } from './voices.service';

const KIND = new ParseEnumPipe(
  Object.fromEntries(VOICE_KINDS.map((kind) => [kind, kind])),
);

@Controller('v1/business/stores/:storeId/voices')
export class VoicesController {
  constructor(
    private readonly voices: VoicesService,
    private readonly reports: StoreReportsService,
  ) {}

  @Get()
  @RequireBusinessPermission('store_profile:write')
  list(
    @CurrentStore() store: StoreContext,
    @ZodQuery(voicesInput) input: z.output<typeof voicesInput>,
  ): Promise<VoicePage> {
    return this.voices.list(store, input);
  }

  @Get('summary')
  @RequireBusinessPermission('store_profile:write')
  summary(@CurrentStore() store: StoreContext): Promise<VoiceSummary> {
    return this.voices.summary(store);
  }

  @Get('reports')
  @RequireBusinessPermission('store_profile:write')
  listReports(@CurrentStore() store: StoreContext): Promise<StoreReportList> {
    return this.reports.list(store);
  }

  @Post('reports/:reportId/answer')
  @HttpCode(200)
  @RequireBusinessPermission('store_profile:write')
  answer(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @IdParam('reportId') reportId: string,
    @ZodBody(answerReportInput) { answer }: z.output<typeof answerReportInput>,
  ): Promise<StoreReport> {
    return this.reports.answer(store, actor, reportId, answer);
  }

  @Put(':kind/:voiceId/reply')
  @RequireBusinessPermission('post:reply', { verifiedStoreOnly: true })
  reply(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @Param('kind', KIND) kind: VoiceKind,
    @IdParam('voiceId') voiceId: string,
    @ZodBody(replyInput) input: z.output<typeof replyInput>,
  ): Promise<StoreReply> {
    return this.voices.reply(store, actor, { kind, id: voiceId }, input);
  }

  @Delete(':kind/:voiceId/reply')
  @HttpCode(204)
  @RequireBusinessPermission('post:reply')
  removeReply(
    @CurrentStore() store: StoreContext,
    @Param('kind', KIND) kind: VoiceKind,
    @IdParam('voiceId') voiceId: string,
  ): Promise<void> {
    return this.voices.removeReply(store, { kind, id: voiceId });
  }

  /** 通報はログインした本人の名前で受け付ける。共用端末からは送れない */
  @Post(':kind/:voiceId/flag')
  @HttpCode(204)
  @RequireBusinessPermission('post:reply', { allow: ['member'] })
  flag(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @Param('kind', KIND) kind: VoiceKind,
    @IdParam('voiceId') voiceId: string,
    @ZodBody(flagInput) input: z.output<typeof flagInput>,
  ): Promise<void> {
    return this.voices.flag(store, actor, { kind, id: voiceId }, input);
  }
}
