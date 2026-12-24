import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { AdsClock } from '../../v1/business/ads/ads-clock.service';
import { OIDCGuard } from '../oidc.guard';

/** #2197 投稿の募集の開始・終了・精算待ちへの移行と、月ごとの振込の一覧。何度呼んでも同じ結果になる */
@Controller('internal/ads')
@UseGuards(OIDCGuard)
export class InternalAdsController {
  constructor(private readonly clock: AdsClock) {}

  @Post('tick')
  @HttpCode(200)
  tick() {
    return this.clock.tick();
  }
}
