import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { AlertDeliveryService } from '../../v1/business/alerts/alert-delivery.service';
import { AlertSweepService } from '../../v1/business/alerts/alert-sweep.service';
import { OIDCGuard } from '../oidc.guard';

/** #2194 店舗の担当者への通知。定期の呼び出しだけが来る。何度呼んでも、同じ通知は 1 通だけ */
@Controller('internal/alerts')
@UseGuards(OIDCGuard)
export class InternalAlertsController {
  constructor(
    private readonly sweep: AlertSweepService,
    private readonly delivery: AlertDeliveryService,
  ) {}

  /** 1 分ごと。受付箱に入ったものを積んで、送る */
  @Post('run')
  @HttpCode(200)
  async run() {
    const { queued } = await this.sweep.collect();
    return { queued, ...(await this.delivery.drain()) };
  }

  /** 10 分ごと。毎朝の予約一覧 */
  @Post('daily-lists')
  @HttpCode(200)
  dailyLists() {
    return this.sweep.collectDailyLists();
  }

  /** 1 日 1 回 */
  @Post('purge')
  @HttpCode(200)
  purge() {
    return this.delivery.purge();
  }
}
