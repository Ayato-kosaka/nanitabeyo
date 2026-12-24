import { Module } from '@nestjs/common';
import { StoresModule } from '../../v1/business/stores/stores.module';
import { InternalStoresController } from './internal-stores.controller';

@Module({
  imports: [StoresModule],
  controllers: [InternalStoresController],
})
export class InternalStoresModule {}
