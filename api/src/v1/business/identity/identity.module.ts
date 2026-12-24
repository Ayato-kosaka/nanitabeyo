import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../core/ledger';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { MeController } from './me.controller';
import { MeService } from './me.service';
import { OrganizationsController } from './organizations.controller';
import { OrganizationsService } from './organizations.service';
import { SecondFactorService } from './second-factor.service';

/** #2194 事業者・店・人・共用端末 */
@Module({
  imports: [LedgerCoreModule],
  controllers: [MeController, OrganizationsController, DevicesController],
  providers: [
    MeService,
    OrganizationsService,
    DevicesService,
    SecondFactorService,
  ],
})
export class IdentityModule {}
