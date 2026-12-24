import { Module } from '@nestjs/common';
import { InternalStaticMasterController } from './internal-static-master.controller';

@Module({ controllers: [InternalStaticMasterController] })
export class InternalStaticMasterModule {}
