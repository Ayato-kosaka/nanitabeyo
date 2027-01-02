import {
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  Param,
  Post,
  Req,
} from '@nestjs/common';
import {
  type GuestPayPage,
  type PaySession,
  paySessionInput,
  testCardInput,
} from '@shared/contracts/payments';
import { linkKindOf } from '@shared/domain/guestLink';
import type { Request } from 'express';
import type { z } from 'zod';
import {
  notFound,
  ThrottleGuest,
  ThrottleGuestWrite,
  ZodBody,
} from '../../../core/business';
import { clientIp } from '../../../core/business/throttle';
import { languageOf } from '../../guest-booking/translate';
import { GuestPayService } from './guest-pay.service';

const PayToken = () =>
  Param('token', {
    transform: (value: string) => {
      if (linkKindOf(value) === 'p') return value;
      throw notFound('NOT_FOUND');
    },
  });

/** #2197 客のカードの画面の API。URL のトークンを持つ人だけが開ける */
@Controller('v1/booking/pay/:token')
export class GuestPayController {
  constructor(private readonly pay: GuestPayService) {}

  @Get()
  @ThrottleGuest()
  @Header('cache-control', 'no-store')
  page(
    @PayToken() token: string,
    @Headers('accept-language') language?: string,
  ): Promise<GuestPayPage> {
    return this.pay.page(token, languageOf(language));
  }

  @Post('session')
  @HttpCode(200)
  @ThrottleGuestWrite()
  @Header('cache-control', 'no-store')
  session(
    @PayToken() token: string,
    @ZodBody(paySessionInput) input: z.output<typeof paySessionInput>,
    @Req() request: Request,
  ): Promise<PaySession> {
    return this.pay.session(token, input.locale, {
      ip: clientIp(request),
      userAgent: request.headers['user-agent'] ?? null,
    });
  }

  @Post('sync')
  @HttpCode(200)
  @ThrottleGuest()
  @Header('cache-control', 'no-store')
  sync(
    @PayToken() token: string,
    @Headers('accept-language') language?: string,
  ): Promise<GuestPayPage> {
    return this.pay.sync(token, languageOf(language));
  }

  /** お試しのときだけ。本物では 404 */
  @Post('test-card')
  @HttpCode(200)
  @ThrottleGuest()
  testCard(
    @PayToken() token: string,
    @ZodBody(testCardInput) input: z.output<typeof testCardInput>,
    @Headers('accept-language') language?: string,
  ): Promise<GuestPayPage> {
    return this.pay.enterTestCard(token, input, languageOf(language));
  }
}
