import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import { idSchema } from '@shared/contracts/common';
import {
  type BroadcastAudience,
  broadcastAudienceInput,
  type BroadcastCount,
  type BroadcastDraft,
  type BroadcastList,
  type MessageList,
  type MessageListInput,
  messageListInput,
  type MessageSettings,
  type MessageSettingsInput,
  messageSettingsInput,
  type PracticeMessage,
  type SaveBroadcastInput,
  saveBroadcastInput,
  type SaveTemplateInput,
  saveTemplateInput,
  type SendMessageInput,
  sendMessageInput,
  type TemplateKey,
  templateKeyInput,
  type TestMessageInput,
  testMessageInput,
  type TestMessageResult,
} from '@shared/contracts/messaging';
import { z } from 'zod';
import { env } from '../../../core/config/env';
import {
  type BusinessRequest,
  CurrentLogin,
  CurrentStore,
  IdParam,
  notFound,
  RequireBusinessPermission,
  RequireOperator,
  type StoreContext,
  ThrottleAuth,
  unprocessable,
  ZodBody,
  ZodParams,
  ZodQuery,
} from '../../../core/business';
import { BroadcastsService } from './broadcasts.service';
import { MessageSender, PracticeSender } from './message-sender';
import { MessagesService } from './messages.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;
const practiceQuery = z.object({ storeId: idSchema.optional() });

@Controller('v1/business/stores/:storeId/messages')
export class MessagesController {
  constructor(private readonly messages: MessagesService) {}

  @Get()
  @RequireBusinessPermission('reservation:read')
  list(
    @CurrentStore() store: StoreContext,
    @ZodQuery(messageListInput) input: MessageListInput,
  ): Promise<MessageList> {
    return this.messages.list(store, input);
  }

  @Get('templates')
  @RequireBusinessPermission('reservation:read')
  settings(@CurrentStore() store: StoreContext): Promise<MessageSettings> {
    return this.messages.settings(store);
  }

  @Put('templates/:kind/:channel/:language')
  @RequireBusinessPermission('message_template:write')
  async save(
    @CurrentStore() store: StoreContext,
    @ZodParams(templateKeyInput) key: TemplateKey,
    @ZodBody(saveTemplateInput) input: SaveTemplateInput,
  ): Promise<MessageSettings> {
    await this.messages.saveTemplate(store, key, input);
    return this.messages.settings(store);
  }

  @Delete('templates/:kind/:channel/:language')
  @RequireBusinessPermission('message_template:write')
  async reset(
    @CurrentStore() store: StoreContext,
    @ZodParams(templateKeyInput) key: TemplateKey,
  ): Promise<MessageSettings> {
    await this.messages.resetTemplate(store, key);
    return this.messages.settings(store);
  }

  @Patch('settings')
  @RequireBusinessPermission('message_template:write')
  async saveSettings(
    @CurrentStore() store: StoreContext,
    @ZodBody(messageSettingsInput) input: MessageSettingsInput,
  ): Promise<MessageSettings> {
    await this.messages.saveSettings(store, input);
    return this.messages.settings(store);
  }

  /** 宛先を省くと、操作した人のログイン用のメールアドレスへ送る */
  @Post('test')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireBusinessPermission('message_template:write')
  async sendTest(
    @CurrentStore() store: StoreContext,
    @CurrentLogin() { email }: Login,
    @ZodBody(testMessageInput) input: TestMessageInput,
  ): Promise<TestMessageResult> {
    const to = input.to ?? email;
    if (!to) throw unprocessable('MESSAGE_NO_CONTACT');
    return this.messages.sendTest(store, to, input);
  }

  @Post('send')
  @HttpCode(200)
  @RequireBusinessPermission('reservation:write')
  async send(
    @CurrentStore() store: StoreContext,
    @ZodBody(sendMessageInput) input: SendMessageInput,
  ): Promise<MessageList> {
    await this.messages.sendNow(store, input);
    return this.messages.list(store, {
      reservationId: input.reservationId,
      limit: 50,
    });
  }
}

@Controller('v1/business/stores/:storeId/messages/broadcasts')
export class BroadcastsController {
  constructor(private readonly broadcasts: BroadcastsService) {}

  @Get()
  @RequireBusinessPermission('message_template:write')
  list(@CurrentStore() store: StoreContext): Promise<BroadcastList> {
    return this.broadcasts.list(store);
  }

  @Get('audience')
  @RequireBusinessPermission('message_template:write')
  count(
    @CurrentStore() store: StoreContext,
    @ZodQuery(broadcastAudienceInput) input: BroadcastAudience,
  ): Promise<BroadcastCount> {
    return this.broadcasts.count(store, input);
  }

  @Put(':broadcastId')
  @RequireBusinessPermission('message_template:write')
  save(
    @CurrentStore() store: StoreContext,
    @IdParam('broadcastId') id: string,
    @ZodBody(saveBroadcastInput) input: SaveBroadcastInput,
  ): Promise<BroadcastDraft> {
    return this.broadcasts.save(store, id, input);
  }

  @Delete(':broadcastId')
  @HttpCode(204)
  @RequireBusinessPermission('message_template:write')
  remove(
    @CurrentStore() store: StoreContext,
    @IdParam('broadcastId') id: string,
  ): Promise<void> {
    return this.broadcasts.remove(store, id);
  }
}

/** 練習用の送信の内容。お客様の宛先と予約の URL が含まれるため、店舗の担当者にも公開しない */
@Controller('v1/business/practice')
export class PracticeMessagesController {
  constructor(
    private readonly sender: MessageSender,
    private readonly practice: PracticeSender,
  ) {}

  @Get('messages')
  @RequireOperator()
  read(
    @ZodQuery(practiceQuery) { storeId }: z.output<typeof practiceQuery>,
  ): readonly PracticeMessage[] {
    // すべての経路が実際の送信になった環境では、参照するものが無い
    const isUsed =
      this.sender.practiceChannels.length > 0 ||
      env.API_NODE_ENV !== 'production';
    if (!isUsed) throw notFound('NOT_FOUND');
    return this.practice.read(storeId ?? null);
  }
}
