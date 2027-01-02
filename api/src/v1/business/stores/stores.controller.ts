import {
  Controller,
  Get,
  HttpCode,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  type ReservationImpact,
  calendarImpactInput,
  hoursImpactInput,
  calendarRangeInput,
  calendarRemoveInput,
  calendarSaveInput,
  type ChangeRequest,
  changeRequestInput,
  confirmCodeInput,
  type EntryLink,
  entryLinkInput,
  entryLinkUpdateInput,
  floorInput,
  holidayRuleInput,
  linkVisibilityInput,
  newRestaurantInput,
  pageBasicInput,
  pageVisibilityInput,
  slotVisibilityInput,
  receptionInput,
  type ReceptionPreview,
  slugInput,
  startVerificationInput,
  type StoreCalendar,
  type StoreCandidate,
  storeCandidatesInput,
  type StoreFloor,
  type StoreHours,
  storeHoursInput,
  type StoreLinks,
  type StorePage,
  type StoreReception,
  type VerificationState,
} from '@shared/contracts/stores';
import type { Request } from 'express';
import type { z } from 'zod';
import {
  type ActorContext,
  CurrentActor,
  CurrentStore,
  conflict,
  forbidden,
  IdParam,
  RequireBusinessLogin,
  RequireBusinessPermission,
  type StoreContext,
  ThrottleAuth,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { CalendarService } from './calendar.service';
import { CandidatesService } from './candidates.service';
import { FloorService } from './floor.service';
import { HoursService } from './hours.service';
import { LinksService } from './links.service';
import { PageService } from './page.service';
import { ReceptionService } from './reception.service';
import { VerificationService } from './verification.service';

type Of<S extends z.ZodTypeAny> = z.output<S>;

/** 店を選ぶとき。まだ店が無いので、ログインだけを見る */
@Controller('v1/business')
export class StoreCandidatesController {
  constructor(private readonly candidates: CandidatesService) {}

  @Get('store-candidates')
  @RequireBusinessLogin()
  search(
    @ZodQuery(storeCandidatesInput) query: Of<typeof storeCandidatesInput>,
  ): Promise<StoreCandidate[]> {
    return this.candidates.search(query);
  }
}

/** 本人確認と «新しい店» の申請 */
@Controller('v1/business/stores/:storeId')
export class StoreVerificationController {
  constructor(
    private readonly verification: VerificationService,
    private readonly candidates: CandidatesService,
  ) {}

  @Get('verification')
  @RequireBusinessPermission('store:verify', { allow: ['member'] })
  read(@CurrentStore() store: StoreContext): Promise<VerificationState> {
    return this.verification.read(store);
  }

  @Post('verification')
  @ThrottleAuth()
  @RequireBusinessPermission('store:verify', { allow: ['member'] })
  async start(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(startVerificationInput)
    { method }: Of<typeof startVerificationInput>,
  ): Promise<VerificationState> {
    await this.verification.start(store, actor, method);
    return this.verification.read(store);
  }

  @Post('verification/:verificationId/code')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireBusinessPermission('store:verify', { allow: ['member'] })
  async confirmCode(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @IdParam('verificationId') id: string,
    @ZodBody(confirmCodeInput) { code }: Of<typeof confirmCodeInput>,
  ): Promise<VerificationState> {
    await this.verification.confirmCode(store, actor, id, code);
    return this.verification.read(store);
  }

  @Post('verification/:verificationId/website')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireBusinessPermission('store:verify', { allow: ['member'] })
  async checkWebsite(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @IdParam('verificationId') id: string,
  ): Promise<VerificationState> {
    await this.verification.checkWebsite(store, actor, id);
    return this.verification.read(store);
  }

  /** 本文がそのまま書類（PDF・写真）。JSON ではない */
  @Post('verification/documents')
  @ThrottleAuth()
  @RequireBusinessPermission('store:verify', { allow: ['member'] })
  async addDocument(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @Req() request: Request,
  ): Promise<VerificationState> {
    await this.verification.addDocument(store, actor, request);
    return this.verification.read(store);
  }

  @Post('new-restaurant')
  @RequireBusinessPermission('store:verify', { allow: ['member'] })
  async requestNew(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(newRestaurantInput) input: Of<typeof newRestaurantInput>,
  ): Promise<VerificationState> {
    await this.candidates.requestNew(store, actor, input);
    return this.verification.read(store);
  }
}

/** 店ページ・営業時間・休み */
@Controller('v1/business/stores/:storeId')
export class StoreProfileController {
  constructor(
    private readonly page: PageService,
    private readonly hours: HoursService,
    private readonly calendar: CalendarService,
  ) {}

  @Get('page')
  @RequireBusinessPermission('store_profile:write', { allowsClosedStore: true })
  readPage(@CurrentStore() store: StoreContext): Promise<StorePage> {
    return this.page.read(store);
  }

  @Put('page')
  @RequireBusinessPermission('store_profile:write')
  savePage(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(pageBasicInput) input: Of<typeof pageBasicInput>,
  ): Promise<StorePage> {
    return this.page.save(store, actor, input);
  }

  @Put('page/visibility')
  @HttpCode(204)
  @RequireBusinessPermission('store:publish')
  setPublished(
    @CurrentStore() store: StoreContext,
    @ZodBody(pageVisibilityInput)
    { isPublished }: Of<typeof pageVisibilityInput>,
  ): Promise<void> {
    return this.page.setPublished(store, isPublished);
  }

  @Put('page/slots/visibility')
  @HttpCode(204)
  @RequireBusinessPermission('store:publish')
  setSlotPaused(
    @CurrentStore() store: StoreContext,
    @ZodBody(slotVisibilityInput) input: Of<typeof slotVisibilityInput>,
  ): Promise<void> {
    return this.page.setSlotPaused(store, input);
  }

  @Post('page/confirm')
  @HttpCode(204)
  @RequireBusinessPermission('store_profile:write')
  confirmInfo(@CurrentStore() store: StoreContext): Promise<void> {
    return this.page.confirmInfo(store);
  }

  @Put('page/links/visibility')
  @HttpCode(204)
  @RequireBusinessPermission('store_profile:write')
  setLinkVisibility(
    @CurrentStore() store: StoreContext,
    @ZodBody(linkVisibilityInput) input: Of<typeof linkVisibilityInput>,
  ): Promise<void> {
    return this.page.setLinkVisibility(store, input);
  }

  @Post('change-requests')
  @RequireBusinessPermission('store_profile:write')
  requestChange(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(changeRequestInput) input: Of<typeof changeRequestInput>,
  ): Promise<ChangeRequest> {
    if (input.kind === 'closure' || input.kind === 'reopening') {
      throw forbidden('PERMISSION_DENIED', undefined, {
        permission: 'store:close',
      });
    }
    return this.page.requestChange(store, actor, input);
  }

  /** 閉店・再開。店のページと予約の両方が止まるので、店長ではなく会社の人が出す */
  @Post('closure-requests')
  @RequireBusinessPermission('store:close', {
    allow: ['member'],
    allowsClosedStore: true,
  })
  requestClosure(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(changeRequestInput) input: Of<typeof changeRequestInput>,
  ): Promise<ChangeRequest> {
    if (store.status === 'closed' && input.kind !== 'reopening') {
      throw conflict('STORE_CLOSED');
    }
    return this.page.requestChange(store, actor, input);
  }

  @Post('change-requests/:requestId/withdraw')
  @HttpCode(204)
  @RequireBusinessPermission('store_profile:write', { allowsClosedStore: true })
  withdrawChange(
    @CurrentStore() store: StoreContext,
    @IdParam('requestId') id: string,
  ): Promise<void> {
    return this.page.withdrawChange(store, id);
  }

  @Get('hours')
  @RequireBusinessPermission('store_profile:write', { allowsClosedStore: true })
  readHours(@CurrentStore() store: StoreContext): Promise<StoreHours> {
    return this.hours.read(store);
  }

  @Put('hours')
  @RequireBusinessPermission('store_profile:write')
  saveHours(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(storeHoursInput) input: Of<typeof storeHoursInput>,
  ): Promise<StoreHours> {
    return this.hours.save(store, actor, input);
  }

  /** 保存する前に、営業時間外になる予約を確認する。客の名前が出るので、予約を見る権限で開く */
  @Post('hours/impact')
  @HttpCode(200)
  @RequireBusinessPermission('reservation:read')
  hoursImpact(
    @CurrentStore() store: StoreContext,
    @ZodBody(hoursImpactInput) input: Of<typeof hoursImpactInput>,
  ): Promise<ReservationImpact> {
    return this.hours.impact(store, input);
  }

  @Get('special-days')
  @RequireBusinessPermission('store_profile:write')
  readCalendar(
    @CurrentStore() store: StoreContext,
    @ZodQuery(calendarRangeInput) range: Of<typeof calendarRangeInput>,
  ): Promise<StoreCalendar> {
    return this.calendar.read(store, range);
  }

  /** 保存する前に、影響する予約を見せる。客の名前が出るので、予約を見る権限で開く */
  @Post('special-days/impact')
  @HttpCode(200)
  @RequireBusinessPermission('reservation:read')
  impact(
    @CurrentStore() store: StoreContext,
    @ZodBody(calendarImpactInput) change: Of<typeof calendarImpactInput>,
  ): Promise<ReservationImpact> {
    return this.calendar.impact(store, change);
  }

  @Post('special-days')
  @RequireBusinessPermission('store_profile:write')
  saveCalendar(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(calendarSaveInput) change: Of<typeof calendarSaveInput>,
  ): Promise<{ ids: string[] }> {
    return this.calendar.save(store, actor, change);
  }

  @Post('special-days/remove')
  @HttpCode(204)
  @RequireBusinessPermission('store_profile:write')
  removeCalendar(
    @CurrentStore() store: StoreContext,
    @ZodBody(calendarRemoveInput) { ids }: Of<typeof calendarRemoveInput>,
  ): Promise<void> {
    return this.calendar.remove(store, ids);
  }

  @Put('special-days/holiday-rule')
  @HttpCode(204)
  @RequireBusinessPermission('booking_settings:write')
  saveHolidayRule(
    @CurrentStore() store: StoreContext,
    @ZodBody(holidayRuleInput) { holidayRule }: Of<typeof holidayRuleInput>,
  ): Promise<void> {
    return this.calendar.saveHolidayRule(store, holidayRule);
  }
}

/** ネット受付の規則・卓・リンク */
@Controller('v1/business/stores/:storeId')
export class StoreSettingsController {
  constructor(
    private readonly reception: ReceptionService,
    private readonly floor: FloorService,
    private readonly links: LinksService,
  ) {}

  @Get('reception')
  @RequireBusinessPermission('booking_settings:write')
  readReception(@CurrentStore() store: StoreContext): Promise<StoreReception> {
    return this.reception.read(store);
  }

  @Put('reception')
  @RequireBusinessPermission('booking_settings:write')
  saveReception(
    @CurrentStore() store: StoreContext,
    @ZodBody(receptionInput) input: Of<typeof receptionInput>,
  ): Promise<StoreReception> {
    return this.reception.save(store, input);
  }

  /** まだ保存していない設定で、客から何時が見えるか。何も書かない */
  @Post('reception/preview')
  @HttpCode(200)
  @RequireBusinessPermission('booking_settings:write')
  previewReception(
    @CurrentStore() store: StoreContext,
    @ZodBody(receptionInput) input: Of<typeof receptionInput>,
  ): Promise<ReceptionPreview> {
    return this.reception.preview(store, input);
  }

  @Get('floor')
  @RequireBusinessPermission('floor:write')
  readFloor(@CurrentStore() store: StoreContext): Promise<StoreFloor> {
    return this.floor.read(store);
  }

  @Put('floor')
  @RequireBusinessPermission('floor:write')
  saveFloor(
    @CurrentStore() store: StoreContext,
    @ZodBody(floorInput) input: Of<typeof floorInput>,
  ): Promise<StoreFloor> {
    return this.floor.save(store, input);
  }

  @Get('booking-links')
  @RequireBusinessPermission('booking_settings:write')
  readLinks(@CurrentStore() store: StoreContext): Promise<StoreLinks> {
    return this.links.read(store);
  }

  @Put('booking-links/slug')
  @HttpCode(204)
  @RequireBusinessPermission('booking_settings:write')
  saveSlug(
    @CurrentStore() store: StoreContext,
    @ZodBody(slugInput) { slug }: Of<typeof slugInput>,
  ): Promise<void> {
    return this.links.saveSlug(store, slug);
  }

  @Post('booking-links')
  @RequireBusinessPermission('booking_settings:write')
  addLink(
    @CurrentStore() store: StoreContext,
    @ZodBody(entryLinkInput) input: Of<typeof entryLinkInput>,
  ): Promise<EntryLink> {
    return this.links.addLink(store, input);
  }

  @Patch('booking-links/:linkId')
  @HttpCode(204)
  @RequireBusinessPermission('booking_settings:write')
  updateLink(
    @CurrentStore() store: StoreContext,
    @IdParam('linkId') id: string,
    @ZodBody(entryLinkUpdateInput) input: Of<typeof entryLinkUpdateInput>,
  ): Promise<void> {
    return this.links.updateLink(store, id, input);
  }
}
