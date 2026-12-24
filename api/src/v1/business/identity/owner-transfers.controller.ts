import { Controller, Delete, Get, HttpCode, Post } from '@nestjs/common';
import {
  type OwnershipStatus,
  ownerTransferInput,
} from '@shared/contracts/company';
import type { z } from 'zod';
import {
  type BusinessRequest,
  CurrentLogin,
  CurrentOrganization,
  IdParam,
  type OrganizationContext,
  RequireBusinessPermission,
  ZodBody,
} from '../../../core/business';
import { OwnerTransfersService } from './owner-transfers.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;

/** #2194 オーナーと、その移譲。受ける人の返事は me.controller */
@Controller('v1/business/organizations/:organizationId')
export class OwnerTransfersController {
  constructor(private readonly transfers: OwnerTransfersService) {}

  @Get('ownership')
  @RequireBusinessPermission('member:read', { allow: ['member'] })
  read(
    @CurrentOrganization() { organizationId }: OrganizationContext,
  ): Promise<OwnershipStatus> {
    return this.transfers.ofOrganization(organizationId);
  }

  @Post('owner-transfers')
  @RequireBusinessPermission('owner:transfer', { allow: ['member'] })
  request(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @CurrentLogin() login: Login,
    @ZodBody(ownerTransferInput) input: z.output<typeof ownerTransferInput>,
  ): Promise<{ id: string }> {
    return this.transfers.request(organizationId, login.userId, input);
  }

  @Delete('owner-transfers/:transferId')
  @HttpCode(204)
  @RequireBusinessPermission('owner:transfer', { allow: ['member'] })
  cancel(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @IdParam('transferId') id: string,
  ): Promise<void> {
    return this.transfers.cancel(organizationId, id);
  }
}
