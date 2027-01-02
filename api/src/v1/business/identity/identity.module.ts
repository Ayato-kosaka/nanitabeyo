import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../core/ledger';
import { MessagingModule } from '../messaging/messaging.module';
import { CompanyController } from './company.controller';
import { DevicesController } from './devices.controller';
import { DevicesService } from './devices.service';
import { InvitationMailer } from './invitation-mailer';
import { InvitationsService } from './invitations.service';
import { LoginSessionsService } from './login-sessions.service';
import { MeController } from './me.controller';
import { MeService } from './me.service';
import { MembersService } from './members.service';
import { OwnerTransfersController } from './owner-transfers.controller';
import { OwnerTransfersService } from './owner-transfers.service';
import { OrganizationsController } from './organizations.controller';
import { OrganizationsService } from './organizations.service';
import {
  InvitationsController,
  OrganizationPeopleController,
  StorePeopleController,
} from './people.controller';
import { RolesService } from './roles.service';
import { SecondFactorService } from './second-factor.service';
import { SecurityService } from './security.service';
import { StaffService } from './staff.service';
import { StoreGroupsService } from './store-groups.service';
import { StoresTodayService } from './stores-today.service';

/** #2194 事業者・店・人・共用端末 */
@Module({
  imports: [LedgerCoreModule, MessagingModule],
  controllers: [
    MeController,
    OrganizationsController,
    OrganizationPeopleController,
    StorePeopleController,
    InvitationsController,
    CompanyController,
    DevicesController,
    OwnerTransfersController,
  ],
  providers: [
    MeService,
    LoginSessionsService,
    StoresTodayService,
    SecondFactorService,
    OrganizationsService,
    MembersService,
    InvitationsService,
    InvitationMailer,
    RolesService,
    StoreGroupsService,
    SecurityService,
    DevicesService,
    StaffService,
    OwnerTransfersService,
  ],
  exports: [MembersService, MeService, OwnerTransfersService],
})
export class IdentityModule {}
