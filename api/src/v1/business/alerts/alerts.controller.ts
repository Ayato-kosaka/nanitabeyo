import { Controller, Delete, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  alertEventParam,
  type AlertList,
  alertListInput,
  alertRecipientCodeInput,
  alertRecipientEventsInput,
  alertRecipientInput,
  type AlertRecipientResult,
  alertRuleInput,
  type AlertSettings,
  readAlertsInput,
} from '@shared/contracts/alerts';
import type { z } from 'zod';
import {
  type ActorContext,
  type BusinessRequest,
  CurrentActor,
  CurrentLogin,
  CurrentStore,
  IdParam,
  RequireBusinessLogin,
  RequireBusinessPermission,
  type StoreContext,
  ThrottleAuth,
  ZodBody,
  ZodParams,
  ZodQuery,
} from '../../../core/business';
import { AlertInboxService } from './alert-inbox.service';
import { AlertRecipientsService } from './alert-recipients.service';
import { AlertSettingsService } from './alert-settings.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;

/** #2194 店舗の通知の設定。宛先には予約の内容が届くので、共用端末からは変更させない */
@Controller('v1/business/stores/:storeId/alert-settings')
export class AlertSettingsController {
  constructor(
    private readonly settings: AlertSettingsService,
    private readonly recipients: AlertRecipientsService,
  ) {}

  @Get()
  @RequireBusinessPermission('booking_settings:write', { allow: ['member'] })
  read(@CurrentStore() store: StoreContext): Promise<AlertSettings> {
    return this.settings.read(store);
  }

  @Put('rules/:event')
  @HttpCode(204)
  @RequireBusinessPermission('booking_settings:write', { allow: ['member'] })
  setRule(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodParams(alertEventParam) { event }: z.output<typeof alertEventParam>,
    @ZodBody(alertRuleInput) input: z.output<typeof alertRuleInput>,
  ): Promise<void> {
    return this.settings.setRule(store, actor, event, input);
  }

  @Post('recipients')
  @ThrottleAuth()
  @RequireBusinessPermission('booking_settings:write', { allow: ['member'] })
  addRecipient(
    @CurrentStore() store: StoreContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(alertRecipientInput) input: z.output<typeof alertRecipientInput>,
  ): Promise<AlertRecipientResult> {
    return this.settings.addRecipient(store, actor, input);
  }

  @Post('recipients/:recipientId/code')
  @HttpCode(204)
  @ThrottleAuth()
  @RequireBusinessPermission('booking_settings:write', { allow: ['member'] })
  confirmRecipient(
    @CurrentStore() store: StoreContext,
    @IdParam('recipientId') id: string,
    @ZodBody(alertRecipientCodeInput)
    { code }: z.output<typeof alertRecipientCodeInput>,
  ): Promise<void> {
    return this.recipients.confirm(store, id, code);
  }

  @Put('recipients/:recipientId')
  @HttpCode(204)
  @RequireBusinessPermission('booking_settings:write', { allow: ['member'] })
  setRecipientEvents(
    @CurrentStore() store: StoreContext,
    @IdParam('recipientId') id: string,
    @ZodBody(alertRecipientEventsInput)
    { events }: z.output<typeof alertRecipientEventsInput>,
  ): Promise<void> {
    return this.recipients.setEvents(store, id, events);
  }

  @Delete('recipients/:recipientId')
  @HttpCode(204)
  @RequireBusinessPermission('booking_settings:write', { allow: ['member'] })
  removeRecipient(
    @CurrentStore() store: StoreContext,
    @IdParam('recipientId') id: string,
  ): Promise<void> {
    return this.recipients.remove(store, id, true);
  }
}

/** #2194 画面の「通知」。会社をまたいで、ログインした本人の分 */
@Controller('v1/business/me/alerts')
export class MyAlertsController {
  constructor(private readonly alerts: AlertInboxService) {}

  @Get()
  @RequireBusinessLogin()
  list(
    @CurrentLogin() login: Login,
    @ZodQuery(alertListInput) input: z.output<typeof alertListInput>,
  ): Promise<AlertList> {
    return this.alerts.list(login.userId, input);
  }

  @Post('read')
  @HttpCode(204)
  @RequireBusinessLogin()
  read(
    @CurrentLogin() login: Login,
    @ZodBody(readAlertsInput) { ids }: z.output<typeof readAlertsInput>,
  ): Promise<void> {
    return this.alerts.read(login.userId, ids);
  }
}
