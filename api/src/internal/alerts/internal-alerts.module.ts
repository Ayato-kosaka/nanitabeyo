import { Module } from '@nestjs/common';
import { AlertsModule } from '../../v1/business/alerts/alerts.module';
import { InternalAlertsController } from './internal-alerts.controller';

@Module({
  imports: [AlertsModule],
  controllers: [InternalAlertsController],
})
export class InternalAlertsModule {}
