import { Controller, Delete, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  ownerRecoveryInput,
  supportListInput,
  supportMessageInput,
  type SupportOrganization,
  type SupportThread,
  type SupportThreadDetail,
} from '@shared/contracts/alerts';
import type { Page } from '@shared/contracts/common';
import { ssoConnectionInput } from '@shared/contracts/company';
import type { z } from 'zod';
import {
  type ActorContext,
  type BusinessRequest,
  CurrentActor,
  CurrentLogin,
  IdParam,
  RequireOperator,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { SsoService } from '../../business/company/sso.service';
import { OwnerTransfersService } from '../../business/identity/owner-transfers.service';
import { SupportService } from '../../business/support/support.service';
import { SupportOrganizationsService } from './support-organizations.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;

/** #2194 運営の「問い合わせ」と、問い合わせから行う会社の手続き */
@Controller('v1/admin')
export class SupportAdminController {
  constructor(
    private readonly support: SupportService,
    private readonly organizations: SupportOrganizationsService,
    private readonly transfers: OwnerTransfersService,
    private readonly sso: SsoService,
  ) {}

  @Get('support-threads')
  @RequireOperator()
  list(
    @ZodQuery(supportListInput) input: z.output<typeof supportListInput>,
  ): Promise<Page<SupportThread>> {
    return this.support.listAll(input);
  }

  @Get('support-threads/:threadId')
  @RequireOperator()
  detail(@IdParam('threadId') id: string): Promise<SupportThreadDetail> {
    return this.support.detailOf(id);
  }

  @Post('support-threads/:threadId/messages')
  @HttpCode(200)
  @RequireOperator()
  reply(
    @CurrentLogin() login: Login,
    @IdParam('threadId') id: string,
    @ZodBody(supportMessageInput) input: z.output<typeof supportMessageInput>,
  ): Promise<SupportThreadDetail> {
    return this.support.replyAsOperator(login.userId, id, input);
  }

  @Post('support-threads/:threadId/close')
  @HttpCode(204)
  @RequireOperator()
  close(@IdParam('threadId') id: string): Promise<void> {
    return this.support.close(id);
  }

  @Get('organizations/:organizationId')
  @RequireOperator()
  organization(
    @CurrentActor() actor: Extract<ActorContext, { kind: 'operator' }>,
    @IdParam('organizationId') id: string,
  ): Promise<SupportOrganization> {
    return this.organizations.read(actor, id);
  }

  // オーナーの交代と SSO は、会社に入れる人を変える。問い合わせを受ける人（support）にはさせない
  @Post('organizations/:organizationId/owner-recovery')
  @RequireOperator('admin')
  requestRecovery(
    @IdParam('organizationId') id: string,
    @ZodBody(ownerRecoveryInput)
    { toMemberId, basis }: z.output<typeof ownerRecoveryInput>,
  ): Promise<{ id: string }> {
    return this.transfers.requestRecovery(id, toMemberId, basis);
  }

  @Post('owner-recoveries/:transferId/approve')
  @HttpCode(204)
  @RequireOperator('admin')
  approveRecovery(
    @CurrentLogin() login: Login,
    @IdParam('transferId') id: string,
  ): Promise<void> {
    return this.transfers.approveRecovery(login.userId, id);
  }

  @Delete('organizations/:organizationId/owner-recovery/:transferId')
  @HttpCode(204)
  @RequireOperator('admin')
  cancelRecovery(
    @IdParam('organizationId') organizationId: string,
    @IdParam('transferId') id: string,
  ): Promise<void> {
    return this.transfers.cancel(organizationId, id);
  }

  @Put('organizations/:organizationId/sso')
  @HttpCode(204)
  @RequireOperator('admin')
  saveSso(
    @IdParam('organizationId') id: string,
    @ZodBody(ssoConnectionInput) input: z.output<typeof ssoConnectionInput>,
  ): Promise<void> {
    return this.sso.save(id, input);
  }
}
