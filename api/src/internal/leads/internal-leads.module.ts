import { Module } from '@nestjs/common';
import { LeadsModule } from '../../v1/business/leads/leads.module';
import { InternalLeadsController } from './internal-leads.controller';

@Module({
  imports: [LeadsModule],
  controllers: [InternalLeadsController],
})
export class InternalLeadsModule {}
