import { Controller, Delete, Get, HttpCode, Post, Put } from '@nestjs/common';
import {
  type OrganizationSecurity,
  storeGroupInput,
  type StoreGroupSummary,
  type StorePinPolicy,
  storePinPolicyInput,
  updateSecurityInput,
} from '@shared/contracts/identity';
import type { z } from 'zod';
import {
  CurrentOrganization,
  CurrentStore,
  IdParam,
  type OrganizationContext,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
} from '../../../core/business';
import { SecurityService } from './security.service';
import { StoreGroupsService } from './store-groups.service';

type GroupInput = z.output<typeof storeGroupInput>;

/** #2194 会社の «店のまとまり» と «入り方の決まり» */
@Controller('v1/business')
export class CompanyController {
  constructor(
    private readonly groups: StoreGroupsService,
    private readonly security: SecurityService,
  ) {}

  @Get('organizations/:organizationId/store-groups')
  @RequireBusinessPermission('member:read', { allow: ['member'] })
  listGroups(
    @CurrentOrganization() { organizationId }: OrganizationContext,
  ): Promise<StoreGroupSummary[]> {
    return this.groups.list(organizationId);
  }

  // まとまりに店を出し入れすると «だれがどの店に入れるか» が変わるので、人の権限と同じ強さにする
  @Post('organizations/:organizationId/store-groups')
  @RequireBusinessPermission('member:write', { allow: ['member'] })
  createGroup(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @ZodBody(storeGroupInput) input: GroupInput,
  ): Promise<{ id: string }> {
    return this.groups.create(organizationId, input);
  }

  @Put('organizations/:organizationId/store-groups/:groupId')
  @HttpCode(204)
  @RequireBusinessPermission('member:write', { allow: ['member'] })
  updateGroup(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @IdParam('groupId') groupId: string,
    @ZodBody(storeGroupInput) input: GroupInput,
  ): Promise<void> {
    return this.groups.update(organizationId, groupId, input);
  }

  @Delete('organizations/:organizationId/store-groups/:groupId')
  @HttpCode(204)
  @RequireBusinessPermission('member:write', { allow: ['member'] })
  deleteGroup(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @IdParam('groupId') groupId: string,
  ): Promise<void> {
    return this.groups.delete(organizationId, groupId);
  }

  @Get('organizations/:organizationId/security')
  @RequireBusinessPermission('member:read', { allow: ['member'] })
  getSecurity(
    @CurrentOrganization() { organizationId }: OrganizationContext,
  ): Promise<OrganizationSecurity> {
    return this.security.ofOrganization(organizationId);
  }

  @Put('organizations/:organizationId/security')
  @HttpCode(204)
  @RequireBusinessPermission('security:write', { allow: ['member'] })
  setSecurity(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @ZodBody(updateSecurityInput)
    { requireSecondFactor }: z.output<typeof updateSecurityInput>,
  ): Promise<void> {
    return this.security.requireSecondFactor(
      organizationId,
      requireSecondFactor,
    );
  }

  @Put('stores/:storeId/pin-policy')
  @HttpCode(204)
  @RequireBusinessPermission('security:write', { allow: ['member'] })
  setPinPolicy(
    @CurrentStore() store: StoreContext,
    @ZodBody(storePinPolicyInput) policy: StorePinPolicy,
  ): Promise<void> {
    return this.security.setPinPolicy(store, policy);
  }
}
