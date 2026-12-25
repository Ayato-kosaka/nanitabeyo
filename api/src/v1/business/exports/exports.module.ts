import { Module } from '@nestjs/common';
import { AuthModule } from '../../../core/auth/auth.module';
import { AnalyticsModule } from '../analytics/analytics.module';
import { ExportsController } from './exports.controller';
import { ExportsService } from './exports.service';

/** #2194 店舗のデータの書き出し（予約・顧客・メニュー・分析） */
@Module({
  imports: [AuthModule, AnalyticsModule],
  controllers: [ExportsController],
  providers: [ExportsService],
})
export class ExportsModule {}
