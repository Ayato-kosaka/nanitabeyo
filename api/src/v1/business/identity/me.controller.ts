import { Controller, Delete, Get, HttpCode, Post, Req } from '@nestjs/common';
import {
  type LoginSession,
  type Me,
  type RecoveryCodes,
  secondFactorCodeInput,
  type SecondFactorEnrollment,
  type SecondFactorStatus,
  type StoreToday,
} from '@shared/contracts/identity';
import type { z } from 'zod';
import {
  type ActorContext,
  type BusinessRequest,
  CurrentActor,
  CurrentLogin,
  IdParam,
  RequireBusinessLogin,
  ThrottleAuth,
  ZodBody,
} from '../../../core/business';
import { LoginSessionsService } from './login-sessions.service';
import { MeService } from './me.service';
import { MembersService } from './members.service';
import { SecondFactorService } from './second-factor.service';
import { StoresTodayService } from './stores-today.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;
type CodeInput = z.output<typeof secondFactorCodeInput>;

@Controller('v1/business/me')
export class MeController {
  constructor(
    private readonly me: MeService,
    private readonly secondFactor: SecondFactorService,
    private readonly sessions: LoginSessionsService,
    private readonly today: StoresTodayService,
    private readonly members: MembersService,
  ) {}

  @Get()
  @RequireBusinessLogin('member', 'device')
  async get(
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
    const login = context.login!;
    await this.sessions.remember(login);
    return this.me.ofUser(login);
  }

  @Get('stores-today')
  @RequireBusinessLogin()
  async storesToday(@CurrentLogin() login: Login): Promise<StoreToday[]> {
    const { stores } = await this.me.ofUser(login);
    return this.today.of(stores);
  }

  @Get('sessions')
  @RequireBusinessLogin()
  async listSessions(@CurrentLogin() login: Login): Promise<LoginSession[]> {
    await this.sessions.remember(login);
    return this.sessions.list(login);
  }

  @Delete('sessions')
  @HttpCode(204)
  @RequireBusinessLogin()
  endAllSessions(@CurrentLogin() login: Login): Promise<void> {
    return this.sessions.revokeAll(login);
  }

  @Delete('sessions/:sessionId')
  @HttpCode(204)
  @RequireBusinessLogin()
  endSession(
    @CurrentLogin() login: Login,
    @IdParam('sessionId') sessionId: string,
  ): Promise<void> {
    return this.sessions.revoke(login, sessionId);
  }

  /** 自分から会社を抜ける。最後のオーナーは抜けられない */
  @Delete('organizations/:organizationId')
  @HttpCode(204)
  @RequireBusinessLogin()
  leaveOrganization(
    @CurrentLogin() login: Login,
    @IdParam('organizationId') organizationId: string,
  ): Promise<void> {
    return this.members.leave({ organizationId, userId: login.userId });
  }

  @Get('second-factor')
  @RequireBusinessLogin()
  secondFactorStatus(
    @CurrentLogin() login: Login,
  ): Promise<SecondFactorStatus> {
    return this.secondFactor.status(login);
  }

  /** 控えをなくした・使い切った。前のコードは、ここで全部使えなくなる */
  @Post('second-factor/recovery-codes')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireBusinessLogin()
  renewRecoveryCodes(@CurrentLogin() login: Login): Promise<RecoveryCodes> {
    return this.secondFactor.renewRecoveryCodes(login);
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
  ): Promise<RecoveryCodes> {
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
