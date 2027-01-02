import {
  Controller,
  Headers,
  HttpCode,
  Param,
  Post,
  type RawBodyRequest,
  Req,
} from '@nestjs/common';
import type { Request } from 'express';
import {
  badRequest,
  BusinessContextService,
  notFound,
} from '../../../core/business';
import { AcceptsUnstorableText } from '../../../core/interceptors/storable-text.interceptor';
import {
  type WebhookEndpoint,
  WebhookSignatureError,
} from './gateway/payment-gateway';
import { hasWebhookSecret, readWebhook } from './gateway/stripe-webhook';
import { ProviderEvents } from './provider-events.service';

const ENDPOINTS: readonly string[] = [
  'platform',
  'connect',
  'accounts',
] satisfies WebhookEndpoint[];

/** #2197 決済会社の通知。鍵の代わりに、届いたままの本文の署名で相手を確かめる */
@Controller('v1/webhooks/stripe')
@AcceptsUnstorableText(
  '署名で差出人を確かめた知らせ。断ると、相手が同じ知らせを送り続ける',
)
export class StripeWebhooksController {
  constructor(
    private readonly events: ProviderEvents,
    private readonly context: BusinessContextService,
  ) {}

  @Post(':endpoint')
  @HttpCode(200)
  async receive(
    @Param('endpoint') endpoint: string,
    @Req() request: RawBodyRequest<Request>,
    @Headers('stripe-signature') signature?: string,
  ): Promise<{ received: true }> {
    const isKnown =
      ENDPOINTS.includes(endpoint) &&
      hasWebhookSecret(endpoint as WebhookEndpoint);
    if (!isKnown) throw notFound('NOT_FOUND');
    if (!signature || !request.rawBody) throw badRequest('VALIDATION_ERROR');
    let event: ReturnType<typeof readWebhook>;
    try {
      event = readWebhook(
        endpoint as WebhookEndpoint,
        request.rawBody,
        signature,
      );
    } catch (error) {
      if (error instanceof WebhookSignatureError) {
        throw badRequest('VALIDATION_ERROR', 'signature');
      }
      throw error;
    }
    await this.context.runAs({ kind: 'system', job: 'payment' }, () =>
      this.events.receive(event),
    );
    return { received: true };
  }
}
