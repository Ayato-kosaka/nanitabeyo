import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  createSupportThreadInput,
  supportMessageInput,
  type SupportThread,
  type SupportThreadDetail,
} from '@shared/contracts/alerts';
import type { z } from 'zod';
import {
  type BusinessRequest,
  CurrentLogin,
  IdParam,
  RequireBusinessLogin,
  ThrottleAuth,
  ZodBody,
} from '../../../core/business';
import { SupportService } from './support.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;

/** #2194 店舗から当社への問い合わせ */
@Controller('v1/business/me/support-threads')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Get()
  @RequireBusinessLogin()
  list(@CurrentLogin() login: Login): Promise<SupportThread[]> {
    return this.support.listMine(login.userId);
  }

  @Get(':threadId')
  @RequireBusinessLogin()
  detail(
    @CurrentLogin() login: Login,
    @IdParam('threadId') id: string,
  ): Promise<SupportThreadDetail> {
    return this.support.detailMine(login.userId, id);
  }

  @Post()
  @ThrottleAuth()
  @RequireBusinessLogin()
  create(
    @CurrentLogin() login: Login,
    @ZodBody(createSupportThreadInput)
    input: z.output<typeof createSupportThreadInput>,
  ): Promise<SupportThreadDetail> {
    return this.support.create(login.userId, input);
  }

  @Post(':threadId/messages')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireBusinessLogin()
  reply(
    @CurrentLogin() login: Login,
    @IdParam('threadId') id: string,
    @ZodBody(supportMessageInput) input: z.output<typeof supportMessageInput>,
  ): Promise<SupportThreadDetail> {
    return this.support.replyMine(login.userId, id, input);
  }
}
