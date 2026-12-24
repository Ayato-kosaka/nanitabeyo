import { Module } from '@nestjs/common';
import { AnalyticsModule } from '../../v1/business/analytics/analytics.module';
import { InternalAnalyticsController } from './internal-analytics.controller';

@Module({
  imports: [AnalyticsModule],
  controllers: [InternalAnalyticsController],
})
export class InternalAnalyticsModule {}
