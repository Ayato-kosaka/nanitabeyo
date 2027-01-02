import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { BillingJobs } from '../../v1/business/billing/billing-jobs.service';
import { PaymentJobs } from '../../v1/business/payments/payment-jobs.service';
import { OIDCGuard } from '../oidc.guard';

/** #2197 お金の見回り。定期の呼び出しだけが来る。何度呼んでも、同じ請求・返金は 1 回しか起きない */
@Controller('internal/payments')
@UseGuards(OIDCGuard)
export class InternalPaymentsController {
  constructor(
    private readonly jobs: PaymentJobs,
    private readonly billingJobs: BillingJobs,
  ) {}

  /** 5 分ごと。止まった呼び出し・処理できなかった通知・日をあけた請求の試し直し */
  @Post('tick')
  @HttpCode(200)
  tick() {
    return this.jobs.tick();
  }

  /** 1 時間ごと。期限切れ・預かったカードを外す・決め忘れの知らせ・突き合わせ・口座の状態 */
  @Post('hourly')
  @HttpCode(200)
  hourly() {
    return this.jobs.hourly();
  }

  /** 1 日 1 回。受信から 90 日を過ぎた、決済会社からの通知の本文を消す (#2361) */
  @Post('events/purge')
  @HttpCode(200)
  purgeEvents() {
    return this.jobs.purge();
  }

  /** 1 日 1 回。利用料: 割引の条件の判定・使った量・来店の還元・請求書・引き落とし */
  @Post('billing')
  @HttpCode(200)
  billing() {
    return this.billingJobs.daily();
  }
}
