import { Module } from '@nestjs/common';
import { LedgerCoreModule } from '../../../core/ledger';
import { SafeFetchModule } from '../../../core/safe-fetch/safe-fetch.module';
import { AlertsModule } from '../alerts/alerts.module';
import { SetupController } from '../setup/setup.controller';
import { SetupService } from '../setup/setup.service';
import { CalendarService } from './calendar.service';
import { CandidatesService } from './candidates.service';
import { ContactGateway } from './contact-gateway';
import { DocumentFiles } from './document-files';
import { FloorService } from './floor.service';
import { HoursService } from './hours.service';
import { ImportsModule } from './imports/imports.module';
import { LinksService } from './links.service';
import { OwnershipService } from './ownership.service';
import { PageService } from './page.service';
import { PracticeService } from './practice.service';
import { PublishChecks } from './publish-checks';
import { ReceptionService } from './reception.service';
import { StorePublisher } from './store-publisher';
import {
  StoreCandidatesController,
  StoreProfileController,
  StoreSettingsController,
  StoreVerificationController,
} from './stores.controller';
import { SupportGrantsController } from './support-grants.controller';
import { SupportGrantsService } from './support-grants.service';
import { VerificationService } from './verification.service';

/** #2194 店の登録・本人確認・店ページ・営業時間・受け方・卓。運営の審査（v1/admin）も同じ部品を使う */
@Module({
  imports: [LedgerCoreModule, SafeFetchModule, AlertsModule, ImportsModule],
  controllers: [
    StoreCandidatesController,
    StoreVerificationController,
    StoreProfileController,
    StoreSettingsController,
    SetupController,
    SupportGrantsController,
  ],
  providers: [
    CalendarService,
    CandidatesService,
    ContactGateway,
    DocumentFiles,
    FloorService,
    HoursService,
    LinksService,
    OwnershipService,
    PageService,
    PracticeService,
    PublishChecks,
    ReceptionService,
    SetupService,
    StorePublisher,
    SupportGrantsService,
    VerificationService,
  ],
  exports: [
    DocumentFiles,
    HoursService,
    ImportsModule,
    OwnershipService,
    PageService,
    PracticeService,
    ReceptionService,
    StorePublisher,
    SupportGrantsService,
    VerificationService,
  ],
})
export class StoresModule {}
