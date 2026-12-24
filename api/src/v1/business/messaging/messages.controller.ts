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
  type MessageList,
  type MessageListInput,
  messageListInput,
  type MessageSettings,
  type MessageSettingsInput,
  messageSettingsInput,
  type PracticeMessage,
  type SaveTemplateInput,
  saveTemplateInput,
  type SendMessageInput,
  sendMessageInput,
  type TemplateKey,
  templateKeyInput,
  testMessageInput,
} from '@shared/contracts/messaging';
import { z } from 'zod';
import {
  type BusinessRequest,
  CurrentLogin,
  CurrentStore,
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

  /** 送り先は選ばせない。店の名前で、だれにでも送れる口になってしまう */
  @Post('test')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireBusinessPermission('message_template:write')
  async sendTest(
    @CurrentStore() store: StoreContext,
    @CurrentLogin() { email }: Login,
    @ZodBody(testMessageInput) input: z.output<typeof testMessageInput>,
  ): Promise<{ to: string }> {
    if (!email) throw unprocessable('MESSAGE_NO_CONTACT');
    await this.messages.sendTest(store, email, input);
    return { to: email };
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

/** «送ったつもり» の箱。客の宛先と予約の鍵が丸ごと入るので、店の人にも見せない */
@Controller('v1/business/practice')
export class PracticeMessagesController {
  constructor(private readonly sender: MessageSender) {}

  @Get('messages')
  @RequireOperator()
  read(
    @ZodQuery(practiceQuery) { storeId }: z.output<typeof practiceQuery>,
  ): readonly PracticeMessage[] {
    if (!(this.sender instanceof PracticeSender)) throw notFound('NOT_FOUND');
    return this.sender.read(storeId ?? null);
  }
}
