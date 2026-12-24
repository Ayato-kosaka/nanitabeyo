import { Controller, Get, Post } from '@nestjs/common';
import {
  createOrganizationInput,
  createStoreInput,
  type CreateOrganizationInput,
  type OrganizationSummary,
  type RestaurantCandidate,
  searchRestaurantsInput,
} from '@shared/contracts/identity';
import type { z } from 'zod';
import {
  type BusinessRequest,
  CurrentLogin,
  CurrentOrganization,
  type OrganizationContext,
  RequireBusinessLogin,
  RequireBusinessPermission,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { OrganizationsService } from './organizations.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;

@Controller('v1/business')
export class OrganizationsController {
  constructor(private readonly organizations: OrganizationsService) {}

  @Post('organizations')
  @RequireBusinessLogin()
  create(
    @CurrentLogin() login: Login,
    @ZodBody(createOrganizationInput) input: CreateOrganizationInput,
  ): Promise<OrganizationSummary> {
    return this.organizations.create(login, input);
  }

  @Get('restaurants')
  @RequireBusinessLogin()
  searchRestaurants(
    @ZodQuery(searchRestaurantsInput) { q }: { q: string },
  ): Promise<RestaurantCandidate[]> {
    return this.organizations.searchRestaurants(q);
  }

  @Post('organizations/:organizationId/stores')
  @RequireBusinessPermission('store:create', { allow: ['member'] })
  createStore(
    @CurrentOrganization() organization: OrganizationContext,
    @ZodBody(createStoreInput) input: z.output<typeof createStoreInput>,
  ): Promise<{ id: string }> {
    return this.organizations.createStore(organization.organizationId, input);
  }
}
