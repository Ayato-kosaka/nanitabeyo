import {
  Controller,
  Headers,
  HttpCode,
  Post,
  type RawBodyRequest,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  BusinessContextService,
  notFound,
  unauthenticated,
} from '../../../../core/business';
import { isSignedByVonage } from '../../voice/phone/vonage';
import { DeliveryConfig } from './delivery-config';
import type { DeliveryReport } from './delivery-report';
import { DeliveryResultsService } from './delivery-results.service';
import { isSignedByResend, reportOfResend } from './resend';
import { reportOfVonage } from './vonage-sms';

type Received = { received: true };

/**
 * #2267 送信サービスから届く、到達・不達・苦情の通知。受信した本文の署名で相手を確認する。
 *
 * 【設計】200 以外を返すと、送信サービスは同じ通知を再送する。扱わない種類・該当しない通知にも 200 を返し、
 * こちらの処理の失敗（DB の停止など）だけを 5xx にして再送を受ける。
 */
@Controller('v1/webhooks/messages')
export class DeliveryWebhooksController {
  constructor(
    private readonly config: DeliveryConfig,
    private readonly results: DeliveryResultsService,
    private readonly context: BusinessContextService,
  ) {}

  @Post('resend')
  @HttpCode(200)
  receiveEmail(
    @Req() { rawBody, body }: RawBodyRequest<Request>,
    @Headers('svix-id') id?: string,
    @Headers('svix-timestamp') timestamp?: string,
    @Headers('svix-signature') signature?: string,
  ): Promise<Received> {
    if (!this.config.email) throw notFound('NOT_FOUND');
    const { webhookSecret } = this.config.email;
    const headers = { id, timestamp, signature };
    if (!rawBody || !isSignedByResend(headers, rawBody, webhookSecret)) {
      throw unauthenticated('UNAUTHENTICATED');
    }
    return this.receive(reportOfResend(body));
  }

  @Post('vonage')
  @HttpCode(200)
  receiveSms(
    @Req() { rawBody, body }: RawBodyRequest<Request>,
    @Headers('authorization') authorization?: string,
  ): Promise<Received> {
    if (!this.config.sms) throw notFound('NOT_FOUND');
    const { signatureSecret } = this.config.sms;
    if (
      !rawBody ||
      !isSignedByVonage(authorization, rawBody, signatureSecret)
    ) {
      throw unauthenticated('UNAUTHENTICATED');
    }
    return this.receive(reportOfVonage(body));
  }

  private async receive(report: DeliveryReport | null): Promise<Received> {
    if (report) {
      await this.context.runAs({ kind: 'system', job: 'message' }, () =>
        this.results.receive(report),
      );
    }
    return { received: true };
  }
}
