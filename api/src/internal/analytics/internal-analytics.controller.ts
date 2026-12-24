import { Controller, HttpCode, Post, UseGuards } from '@nestjs/common';
import { MetricsRollup } from '../../v1/business/analytics/metrics-rollup.service';
import { OIDCGuard } from '../oidc.guard';

/** #2194 分析の集計。定期の呼び出しだけが来る。何度呼んでも同じ結果になる */
@Controller('internal/analytics')
@UseGuards(OIDCGuard)
export class InternalAnalyticsController {
  constructor(private readonly metrics: MetricsRollup) {}

  /** 毎日 1 回、営業日が変わったあと（朝 5 時すぎ） */
  @Post('rollup')
  @HttpCode(200)
  rollup() {
    return this.metrics.runAll();
  }
}
