import { Controller, Delete, Get, HttpCode, Post, Req } from '@nestjs/common';
import {
  type Me,
  secondFactorCodeInput,
  type SecondFactorEnrollment,
} from '@shared/contracts/identity';
import type { z } from 'zod';
import {
  type ActorContext,
  type BusinessRequest,
  BusinessTransaction,
  CurrentActor,
  CurrentLogin,
  RequireBusinessLogin,
  ThrottleAuth,
  ZodBody,
} from '../../../core/business';
import { MeService } from './me.service';
import { SecondFactorService } from './second-factor.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;
type CodeInput = z.output<typeof secondFactorCodeInput>;

@Controller('v1/business/me')
export class MeController {
  constructor(
    private readonly me: MeService,
    private readonly secondFactor: SecondFactorService,
    private readonly transaction: BusinessTransaction,
  ) {}

  @Get()
  @RequireBusinessLogin('member', 'device')
  get(
    @Req() request: BusinessRequest,
    @CurrentActor() actor: ActorContext,
  ): Promise<Me> {
    const context = request.business!;
    if (actor.kind === 'device' || actor.kind === 'staff') {
      return this.me.ofDevice(context, {
        id: actor.deviceId,
        name: actor.name,
      });
    }
    return this.me.ofUser(context.login!);
  }

  /** この人の店向けのログインを、いまのものも含めて全部切る。一般向けアプリのログインには触らない */
  @Delete('sessions')
  @HttpCode(204)
  @RequireBusinessLogin()
  async endAllSessions(@CurrentLogin() login: Login): Promise<void> {
    await this.transaction.db.member_sessions.updateMany({
      where: { user_id: login.userId, revoked_at: null },
      data: { revoked_at: new Date(), revoked_reason: 'signed_out_everywhere' },
    });
  }

  @Post('second-factor')
  @ThrottleAuth()
  @RequireBusinessLogin()
  begin(@CurrentLogin() login: Login): Promise<SecondFactorEnrollment> {
    return this.secondFactor.begin(login);
  }

  @Post('second-factor/confirm')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireBusinessLogin()
  confirm(
    @CurrentLogin() login: Login,
    @ZodBody(secondFactorCodeInput) { code }: CodeInput,
  ): Promise<{ recoveryCodes: string[] }> {
    return this.secondFactor.confirm(login, code);
  }

  @Post('second-factor/verify')
  @HttpCode(204)
  @ThrottleAuth()
  @RequireBusinessLogin()
  verify(
    @CurrentLogin() login: Login,
    @ZodBody(secondFactorCodeInput) { code }: CodeInput,
  ): Promise<void> {
    return this.secondFactor.verify(login, code);
  }

  @Post('second-factor/recover')
  @HttpCode(204)
  @ThrottleAuth()
  @RequireBusinessLogin()
  recover(
    @CurrentLogin() login: Login,
    @ZodBody(secondFactorCodeInput) { code }: CodeInput,
  ): Promise<void> {
    return this.secondFactor.recover(login, code);
  }
}
