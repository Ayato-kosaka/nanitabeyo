import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Put,
} from '@nestjs/common';
import {
  createInvitationInput,
  createStoreInvitationInput,
  endMemberInput,
  type InvitationAccepted,
  type InvitationPreview,
  type InvitationSent,
  type InvitationSummary,
  type MemberSummary,
  type RoleSummary,
  updateMemberInput,
  updateRoleInput,
} from '@shared/contracts/identity';
import type { z } from 'zod';
import {
  type BusinessRequest,
  CurrentLogin,
  CurrentOrganization,
  CurrentStore,
  IdParam,
  type OrganizationContext,
  PublicBusinessRoute,
  RequireBusinessLogin,
  RequireBusinessPermission,
  type StoreContext,
  ThrottleAuth,
  ThrottlePublicAuth,
  ZodBody,
} from '../../../core/business';
import { InvitationsService } from './invitations.service';
import { MembersService } from './members.service';
import { RolesService } from './roles.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;
type EndInput = z.output<typeof endMemberInput>;
const member = { allow: ['member' as const] };
const by = (scope: OrganizationContext, login: Login) => ({
  organizationId: scope.organizationId,
  userId: login.userId,
});

/**
 * #2194 会社の人・招待・役割。
 *
 * 【設計】同じ操作の API が会社と店の 2 つある。1 店だけの店長は会社の APIに入れない
 * （全店の権限を持たない）ので、自分の店の人を見る・スタッフを招くのは店の APIからする。
 */
@Controller('v1/business/organizations/:organizationId')
export class OrganizationPeopleController {
  constructor(
    private readonly members: MembersService,
    private readonly invitations: InvitationsService,
    private readonly roles: RolesService,
  ) {}

  @Get('members')
  @RequireBusinessPermission('member:read', member)
  listMembers(
    @CurrentOrganization() organization: OrganizationContext,
    @CurrentLogin() login: Login,
  ): Promise<MemberSummary[]> {
    return this.members.list(by(organization, login));
  }

  @Patch('members/:memberId')
  @HttpCode(204)
  @RequireBusinessPermission('member:write', member)
  updateMember(
    @CurrentOrganization() organization: OrganizationContext,
    @CurrentLogin() login: Login,
    @IdParam('memberId') memberId: string,
    @ZodBody(updateMemberInput) input: z.output<typeof updateMemberInput>,
  ): Promise<void> {
    return this.members.update(by(organization, login), memberId, input);
  }

  @Post('members/:memberId/suspend')
  @HttpCode(204)
  @RequireBusinessPermission('member:write', member)
  suspend(
    @CurrentOrganization() organization: OrganizationContext,
    @CurrentLogin() login: Login,
    @IdParam('memberId') memberId: string,
    @ZodBody(endMemberInput) input: EndInput,
  ): Promise<void> {
    return this.members.suspend(by(organization, login), memberId, input);
  }

  @Post('members/:memberId/resume')
  @HttpCode(204)
  @RequireBusinessPermission('member:write', member)
  resume(
    @CurrentOrganization() organization: OrganizationContext,
    @CurrentLogin() login: Login,
    @IdParam('memberId') memberId: string,
  ): Promise<void> {
    return this.members.resume(by(organization, login), memberId);
  }

  @Post('members/:memberId/remove')
  @HttpCode(204)
  @RequireBusinessPermission('member:write', member)
  remove(
    @CurrentOrganization() organization: OrganizationContext,
    @CurrentLogin() login: Login,
    @IdParam('memberId') memberId: string,
    @ZodBody(endMemberInput) input: EndInput,
  ): Promise<void> {
    return this.members.remove(by(organization, login), memberId, input);
  }

  @Delete('members/:memberId/second-factor')
  @HttpCode(204)
  @RequireBusinessPermission('security:write', member)
  resetSecondFactor(
    @CurrentOrganization() organization: OrganizationContext,
    @CurrentLogin() login: Login,
    @IdParam('memberId') memberId: string,
  ): Promise<void> {
    return this.members.resetSecondFactor(by(organization, login), memberId);
  }

  @Get('invitations')
  @RequireBusinessPermission('member:read', member)
  listInvitations(
    @CurrentOrganization() organization: OrganizationContext,
    @CurrentLogin() login: Login,
  ): Promise<InvitationSummary[]> {
    return this.invitations.list(by(organization, login));
  }

  @Post('invitations')
  @RequireBusinessPermission('member:invite', member)
  invite(
    @CurrentOrganization() organization: OrganizationContext,
    @CurrentLogin() login: Login,
    @ZodBody(createInvitationInput)
    input: z.output<typeof createInvitationInput>,
  ): Promise<InvitationSent> {
    return this.invitations.create(by(organization, login), input);
  }

  @Post('invitations/:invitationId/resend')
  @HttpCode(200)
  @RequireBusinessPermission('member:invite', member)
  resend(
    @CurrentOrganization() organization: OrganizationContext,
    @CurrentLogin() login: Login,
    @IdParam('invitationId') invitationId: string,
  ): Promise<InvitationSent> {
    return this.invitations.resend(by(organization, login), invitationId);
  }

  @Delete('invitations/:invitationId')
  @HttpCode(204)
  @RequireBusinessPermission('member:invite', member)
  revoke(
    @CurrentOrganization() organization: OrganizationContext,
    @CurrentLogin() login: Login,
    @IdParam('invitationId') invitationId: string,
  ): Promise<void> {
    return this.invitations.revoke(by(organization, login), invitationId);
  }

  @Get('roles')
  @RequireBusinessPermission('member:read', member)
  listRoles(
    @CurrentOrganization() organization: OrganizationContext,
  ): Promise<RoleSummary[]> {
    return this.roles.list(organization.organizationId);
  }

  @Put('roles/:role')
  @HttpCode(204)
  @RequireBusinessPermission('member:write', member)
  updateRole(
    @CurrentOrganization() organization: OrganizationContext,
    @CurrentLogin() login: Login,
    @Param('role') role: string,
    @ZodBody(updateRoleInput) { permissions }: z.output<typeof updateRoleInput>,
  ): Promise<void> {
    return this.roles.update(organization, login.userId, role, permissions);
  }
}

@Controller('v1/business/stores/:storeId')
export class StorePeopleController {
  constructor(
    private readonly members: MembersService,
    private readonly invitations: InvitationsService,
  ) {}

  @Get('members')
  @RequireBusinessPermission('member:read', member)
  listMembers(
    @CurrentStore() store: StoreContext,
    @CurrentLogin() login: Login,
  ): Promise<MemberSummary[]> {
    return this.members.list(by(store, login), store.storeId);
  }

  @Get('invitations')
  @RequireBusinessPermission('member:read', member)
  listInvitations(
    @CurrentStore() store: StoreContext,
    @CurrentLogin() login: Login,
  ): Promise<InvitationSummary[]> {
    return this.invitations.list(by(store, login), store.storeId);
  }

  @Post('invitations')
  @RequireBusinessPermission('member:invite', member)
  invite(
    @CurrentStore() { storeId, ...store }: StoreContext,
    @CurrentLogin() login: Login,
    @ZodBody(createStoreInvitationInput)
    { role, ...input }: z.output<typeof createStoreInvitationInput>,
  ): Promise<InvitationSent> {
    return this.invitations.create(by(store, login), {
      ...input,
      roles: [{ role, storeId, groupId: null }],
    });
  }

  @Post('invitations/:invitationId/resend')
  @HttpCode(200)
  @RequireBusinessPermission('member:invite', member)
  resend(
    @CurrentStore() store: StoreContext,
    @CurrentLogin() login: Login,
    @IdParam('invitationId') invitationId: string,
  ): Promise<InvitationSent> {
    return this.invitations.resend(
      by(store, login),
      invitationId,
      store.storeId,
    );
  }

  @Delete('invitations/:invitationId')
  @HttpCode(204)
  @RequireBusinessPermission('member:invite', member)
  revoke(
    @CurrentStore() store: StoreContext,
    @CurrentLogin() login: Login,
    @IdParam('invitationId') invitationId: string,
  ): Promise<void> {
    return this.invitations.revoke(
      by(store, login),
      invitationId,
      store.storeId,
    );
  }
}

/** 招かれた人の側。合言葉（リンクの末尾）を持っている人だけが開ける */
@Controller('v1/business/invitations/:token')
export class InvitationsController {
  constructor(private readonly invitations: InvitationsService) {}

  @Get()
  @ThrottlePublicAuth()
  @PublicBusinessRoute('ログインの前に、どの店からの招待かを見せる')
  preview(@Param('token') token: string): Promise<InvitationPreview> {
    return this.invitations.preview(token);
  }

  @Post('accept')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireBusinessLogin()
  accept(
    @CurrentLogin() login: Login,
    @Param('token') token: string,
  ): Promise<InvitationAccepted> {
    return this.invitations.accept(login, token);
  }
}
