import { Controller, Delete, HttpCode, Post } from '@nestjs/common';
import {
  type EmbedExchangeInput,
  embedExchangeInput,
  type EmbedRenewed,
  type EmbedSession,
} from '@shared/contracts/posConnection';
import {
  IdParam,
  PublicBusinessRoute,
  ThrottlePublicAuth,
  ZodBody,
} from '../../core/business';
import { CurrentEmbed, EmbedRoute } from './embed-session.guard';
import { type EmbedCaller, EmbedService } from './embed.service';

/** #2194 POS の画面の中で開いた台帳の、接続の始まりと終わり */
@Controller('v1/partner/embed')
export class EmbedController {
  constructor(private readonly embed: EmbedService) {}

  @Post('connections/:connectionId/exchange')
  @HttpCode(200)
  @PublicBusinessRoute('起動用の URL の 1 回だけ有効な値で確かめる')
  @ThrottlePublicAuth()
  exchange(
    @IdParam('connectionId') connectionId: string,
    @ZodBody(embedExchangeInput) input: EmbedExchangeInput,
  ): Promise<EmbedSession> {
    return this.embed.exchange(connectionId, input);
  }

  @Post('session/renew')
  @HttpCode(200)
  @EmbedRoute(null)
  renew(@CurrentEmbed() caller: EmbedCaller): Promise<EmbedRenewed> {
    return this.embed.renew(caller);
  }

  @Delete('session')
  @HttpCode(204)
  @EmbedRoute(null)
  end(@CurrentEmbed() caller: EmbedCaller): Promise<void> {
    return this.embed.end(caller);
  }
}
