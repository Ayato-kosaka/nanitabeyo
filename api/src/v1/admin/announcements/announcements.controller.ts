import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  type Announcement,
  type AnnouncementAudience,
  announcementAudienceInput,
  announcementInput,
  type OrganizationHit,
  organizationSearchInput,
} from '@shared/contracts/ops';
import type { z } from 'zod';
import {
  type BusinessRequest,
  CurrentLogin,
  RequireOperator,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { AnnouncementsService } from './announcements.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;

/** #2194 運営から店舗へのお知らせ。全社に届くため、送信できるのは管理者の権限を持つ運営だけ */
@Controller('v1/admin/announcements')
export class AnnouncementsController {
  constructor(private readonly announcements: AnnouncementsService) {}

  @Get()
  @RequireOperator()
  list(): Promise<Announcement[]> {
    return this.announcements.list();
  }

  @Get('organizations')
  @RequireOperator('admin')
  organizations(
    @ZodQuery(organizationSearchInput)
    { q }: z.output<typeof organizationSearchInput>,
  ): Promise<OrganizationHit[]> {
    return this.announcements.organizations(q);
  }

  @Post('audience')
  @HttpCode(200)
  @RequireOperator('admin')
  audience(
    @ZodBody(announcementAudienceInput)
    { organizationIds }: z.output<typeof announcementAudienceInput>,
  ): Promise<AnnouncementAudience> {
    return this.announcements.count(organizationIds);
  }

  @Post()
  @HttpCode(204)
  @RequireOperator('admin')
  publish(
    @CurrentLogin() { userId }: Login,
    @ZodBody(announcementInput) input: z.output<typeof announcementInput>,
  ): Promise<void> {
    return this.announcements.publish(userId, input);
  }
}
