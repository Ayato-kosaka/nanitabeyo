import { Module } from '@nestjs/common';
import { AdsModule } from '../../v1/business/ads/ads.module';
import { InternalAdsController } from './internal-ads.controller';

@Module({
  imports: [AdsModule],
  controllers: [InternalAdsController],
})
export class InternalAdsModule {}
