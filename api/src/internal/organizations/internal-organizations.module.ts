import { Module } from '@nestjs/common';
import { CompanyModule } from '../../v1/business/company/company.module';
import { IdentityModule } from '../../v1/business/identity/identity.module';
import { InternalOrganizationsController } from './internal-organizations.controller';

@Module({
  imports: [CompanyModule, IdentityModule],
  controllers: [InternalOrganizationsController],
})
export class InternalOrganizationsModule {}
