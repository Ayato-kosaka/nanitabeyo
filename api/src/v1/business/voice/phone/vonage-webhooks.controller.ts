import {
  Body,
  Controller,
  Headers,
  HttpCode,
  Post,
  type RawBodyRequest,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import {
  badRequest,
  IdParam,
  notFound,
  unauthenticated,
} from '../../../../core/business';
import { AcceptsUnstorableText } from '../../../../core/interceptors/storable-text.interceptor';
import { SkipResponseWrap } from '../../../../core/interceptors/response-wrap.interceptor';
import { PhoneCallsService } from './phone-calls.service';
import { PhoneConfig } from './phone-config';
import { isSignedByVonage, type Ncco } from './vonage';

const text = z.string().max(100);
const incomingSchema = z.object({
  from: text.optional(),
  to: text.optional(),
  uuid: text.min(1),
});
const eventSchema = z.object({
  uuid: text.optional(),
  status: text.optional(),
});

/** #2194 電話の会社からの通知。鍵の代わりに、届いたままの本文の署名で相手を確かめる */
@Controller('v1/webhooks/vonage')
@AcceptsUnstorableText(
  '署名で差出人を確かめた知らせ。断ると、相手が同じ知らせを送り続ける',
)
@SkipResponseWrap()
export class VonageWebhooksController {
  constructor(
    private readonly calls: PhoneCallsService,
    private readonly config: PhoneConfig,
  ) {}

  /** 着信。返した順に通話が進む */
  @Post('answer')
  @HttpCode(200)
  answer(
    @Req() request: RawBodyRequest<Request>,
    @Body() body: unknown,
    @Headers('authorization') authorization?: string,
  ): Promise<Ncco> {
    this.requireVonage(request, authorization);
    const incoming = incomingSchema.safeParse(body);
    if (!incoming.success) throw badRequest('VALIDATION_ERROR');
    return this.calls.answer(incoming.data);
  }

  /** 通話の状態が変わった */
  @Post('event')
  @HttpCode(200)
  async event(
    @Req() request: RawBodyRequest<Request>,
    @Body() body: unknown,
    @Headers('authorization') authorization?: string,
  ): Promise<Ncco> {
    this.requireVonage(request, authorization);
    const { data } = eventSchema.safeParse(body);
    if (data?.uuid && data.status === 'completed')
      await this.calls.hungUp(data.uuid);
    return [];
  }

  /** 店の人の電話を鳴らした結果 */
  @Post('transfer/:callId')
  @HttpCode(200)
  transfer(
    @Req() request: RawBodyRequest<Request>,
    @Body() body: unknown,
    @IdParam('callId') callId: string,
    @Headers('authorization') authorization?: string,
  ): Promise<Ncco> {
    this.requireVonage(request, authorization);
    const { data } = eventSchema.safeParse(body);
    return this.calls.afterTransfer(callId, data?.status ?? '');
  }

  private requireVonage(
    { rawBody }: RawBodyRequest<Request>,
    authorization: string | undefined,
  ): void {
    const { signatureSecret } = this.config;
    if (!signatureSecret) throw notFound('NOT_FOUND');
    if (!rawBody || !isSignedByVonage(authorization, rawBody, signatureSecret))
      throw unauthenticated('UNAUTHENTICATED');
  }
}
