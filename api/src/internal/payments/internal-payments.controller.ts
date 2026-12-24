import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { PaymentJobs } from '../../v1/business/payments/payment-jobs.service';
import { OIDCGuard } from '../oidc.guard';

/** #2197 お金の見回り。定期の呼び出しだけが来る。何度呼んでも、同じ請求・返金は 1 回しか起きない */
@Controller('internal/payments')
@UseGuards(OIDCGuard)
export class InternalPaymentsController {
  constructor(private readonly jobs: PaymentJobs) {}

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
}
