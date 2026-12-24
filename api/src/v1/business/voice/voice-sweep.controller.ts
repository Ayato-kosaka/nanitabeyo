import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { OIDCGuard } from '../../../internal/oidc.guard';
import { VoiceCallsService } from './voice-calls.service';

/** #2194 通話の片付け。10 分ごとの定期から呼ぶ。何度呼んでもよい */
@Controller('internal/voice')
@UseGuards(OIDCGuard)
export class VoiceSweepController {
  constructor(private readonly calls: VoiceCallsService) {}

  @Post('sweep')
  @HttpCode(200)
  sweep(): Promise<{ closed: number; purged: number }> {
    return this.calls.sweep();
  }
}
