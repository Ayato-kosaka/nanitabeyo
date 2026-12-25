import { Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  rateVoiceCallInput,
  type RateVoiceCallInput,
  startVoiceCallInput,
  type StartVoiceCallInput,
  VOICE_FEATURE,
  type VoiceCall,
  type VoiceCallList,
  voiceCallListInput,
  type VoiceCallListInput,
  type VoiceLiveTicket,
  type VoiceTranscript,
  type VoiceSettings,
  voiceSettingsInput,
  type VoiceSettingsInput,
  type VoiceTrialSetup,
  voiceTurnInput,
  type VoiceTurnInput,
} from '@shared/contracts/voice';
import {
  type ActorContext,
  CurrentActor,
  CurrentStore,
  IdParam,
  RequireBusinessPermission,
  RequireFeature,
  type StoreContext,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { LiveCallsService } from './live/live-calls.service';
import { VoiceCallsService } from './voice-calls.service';
import { VoiceSettingsService } from './voice-settings.service';

/** #2194 電話の AI。許可した利用者のほかには 404 */
@Controller('v1/business/stores/:storeId/voice')
@RequireFeature(VOICE_FEATURE)
export class VoiceController {
  constructor(
    private readonly calls: VoiceCallsService,
    private readonly settings: VoiceSettingsService,
    private readonly lives: LiveCallsService,
  ) {}

  @Get('settings')
  @RequireBusinessPermission('voice:settings')
  readSettings(@CurrentStore() store: StoreContext): Promise<VoiceSettings> {
    return this.settings.read(store);
  }

  @Put('settings')
  @RequireBusinessPermission('voice:settings')
  writeSettings(
    @CurrentStore() store: StoreContext,
    @ZodBody(voiceSettingsInput) input: VoiceSettingsInput,
  ): Promise<VoiceSettings> {
    return this.settings.write(store, input);
  }

  @Get('trial')
  @RequireBusinessPermission('voice:read')
  readTrial(@CurrentStore() store: StoreContext): Promise<VoiceTrialSetup> {
    return this.settings.readForTrial(store);
  }

  @Get('calls')
  @RequireBusinessPermission('voice:read')
  list(
    @CurrentStore() store: StoreContext,
    @ZodQuery(voiceCallListInput) input: VoiceCallListInput,
  ): Promise<VoiceCallList> {
    return this.calls.list(store, input);
  }

  @Post('calls')
  @HttpCode(200)
  @RequireBusinessPermission('voice:read')
  start(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(startVoiceCallInput) input: StartVoiceCallInput,
  ): Promise<VoiceCall> {
    return this.calls.start(store, actor, input);
  }

  /** 音声モデルとの通話。線をつなぐ合言葉を返す（つなぐ先は LINE_PATH） */
  @Post('live-calls')
  @HttpCode(200)
  @RequireBusinessPermission('voice:read')
  startLive(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(startVoiceCallInput) input: StartVoiceCallInput,
  ): Promise<VoiceLiveTicket> {
    return this.lives.openFromBrowser(store, actor, input);
  }

  @Get('calls/:callId')
  @RequireBusinessPermission('voice:read')
  get(
    @CurrentStore() store: StoreContext,
    @IdParam('callId') callId: string,
  ): Promise<VoiceCall> {
    return this.calls.get(store, callId);
  }

  @Post('calls/:callId/turns')
  @HttpCode(200)
  @RequireBusinessPermission('voice:read')
  say(
    @CurrentStore() store: StoreContext,
    @IdParam('callId') callId: string,
    @ZodBody(voiceTurnInput) input: VoiceTurnInput,
  ): Promise<VoiceCall> {
    return this.calls.say(store, callId, input);
  }

  @Post('calls/:callId/end')
  @HttpCode(200)
  @RequireBusinessPermission('voice:read')
  end(
    @CurrentStore() store: StoreContext,
    @IdParam('callId') callId: string,
  ): Promise<VoiceCall> {
    return this.calls.end(store, callId);
  }

  @Get('calls/:callId/transcript')
  @RequireBusinessPermission('voice:listen')
  transcript(
    @CurrentStore() store: StoreContext,
    @IdParam('callId') callId: string,
  ): Promise<VoiceTranscript> {
    return this.calls.transcript(store, callId);
  }

  @Put('calls/:callId/rating')
  @RequireBusinessPermission('voice:read')
  rate(
    @CurrentStore() store: StoreContext,
    @IdParam('callId') callId: string,
    @ZodBody(rateVoiceCallInput) input: RateVoiceCallInput,
  ): Promise<VoiceCall> {
    return this.calls.rate(store, callId, input);
  }
}
