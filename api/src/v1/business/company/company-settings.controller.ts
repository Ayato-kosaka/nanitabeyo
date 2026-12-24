import { randomUUID } from 'node:crypto';
import { Controller, Get, HttpCode, Post, Put } from '@nestjs/common';
import type { SupportThreadDetail } from '@shared/contracts/alerts';
import {
  type ClosedOrganization,
  closeOrganizationInput,
  type ClosingStatus,
  type DataExport,
  dataExportInput,
  guestRetentionInput,
  organizationAgreementInput,
  type OrganizationProfile,
  organizationProfileInput,
  ssoRequestInput,
  type SsoStatus,
  storeCopyInput,
  type StoreCopyPreview,
  storeCopyPreviewInput,
} from '@shared/contracts/company';
import type { z } from 'zod';
import {
  type ActorContext,
  type BusinessRequest,
  CurrentActor,
  CurrentLogin,
  CurrentOrganization,
  IdParam,
  type OrganizationContext,
  RequireBusinessLogin,
  RequireBusinessPermission,
  ThrottleAuth,
  ZodBody,
} from '../../../core/business';
import { assertSecondFactorFor } from '../identity/login-factor';
import { SupportService } from '../support/support.service';
import { ClosingService } from './closing.service';
import { DataExportService } from './data-export.service';
import { OrganizationProfileService } from './organization-profile.service';
import { SSO_REQUEST_SCREEN, SsoService } from './sso.service';
import { StoreCopyService } from './store-copy.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;
const SSO_PROVIDERS = {
  entra: 'Microsoft Entra ID',
  google: 'Google Workspace',
  okta: 'Okta',
  other: 'その他',
} as const;

/** #2194 会社の情報・店舗のコピー・書き出し・解約・SSO。人と役割は identity */
@Controller('v1/business/organizations/:organizationId')
export class CompanySettingsController {
  constructor(
    private readonly profile: OrganizationProfileService,
    private readonly copies: StoreCopyService,
    private readonly exports: DataExportService,
    private readonly closing: ClosingService,
    private readonly sso: SsoService,
    private readonly support: SupportService,
  ) {}

  @Get('profile')
  @RequireBusinessPermission('billing:read', { allow: ['member'] })
  readProfile(
    @CurrentOrganization() { organizationId }: OrganizationContext,
  ): Promise<OrganizationProfile> {
    return this.profile.read(organizationId);
  }

  @Put('profile')
  @HttpCode(204)
  @RequireBusinessPermission('organization:write', { allow: ['member'] })
  updateProfile(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @ZodBody(organizationProfileInput)
    input: z.output<typeof organizationProfileInput>,
  ): Promise<void> {
    return this.profile.update(organizationId, input);
  }

  @Put('guest-retention')
  @HttpCode(204)
  @RequireBusinessPermission('organization:write', { allow: ['member'] })
  setGuestRetention(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @ZodBody(guestRetentionInput)
    { months }: z.output<typeof guestRetentionInput>,
  ): Promise<void> {
    return this.profile.setGuestRetention(organizationId, months);
  }

  @Post('agreements')
  @HttpCode(204)
  @RequireBusinessPermission('agreement:sign', { allow: ['member'] })
  sign(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @CurrentLogin() login: Login,
    @ZodBody(organizationAgreementInput)
    input: z.output<typeof organizationAgreementInput>,
  ): Promise<void> {
    return this.profile.sign(organizationId, login.userId, input);
  }

  @Post('store-copies/preview')
  @HttpCode(200)
  @RequireBusinessPermission('store:create', { allow: ['member'] })
  previewCopy(
    @CurrentOrganization() organization: OrganizationContext,
    @ZodBody(storeCopyPreviewInput)
    input: z.output<typeof storeCopyPreviewInput>,
  ): Promise<StoreCopyPreview> {
    return this.copies.preview(organization, input);
  }

  @Post('store-copies')
  @HttpCode(204)
  @RequireBusinessPermission('store:create', { allow: ['member'] })
  copy(
    @CurrentOrganization() organization: OrganizationContext,
    @CurrentActor() actor: ActorContext,
    @ZodBody(storeCopyInput) input: z.output<typeof storeCopyInput>,
  ): Promise<void> {
    return this.copies.copy(organization, actor, input);
  }

  @Post('exports')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireBusinessPermission('guest:export', { allow: ['member'] })
  exportAll(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @CurrentLogin() login: Login,
    @ZodBody(dataExportInput) { reason }: z.output<typeof dataExportInput>,
  ): Promise<DataExport> {
    return this.exports.export(organizationId, login.userId, reason);
  }

  // 状況は、解約する人だけでなく本部の担当者も確かめられるように、書き込みより弱い権限にする
  @Get('closing')
  @RequireBusinessPermission('billing:read', { allow: ['member'] })
  closingStatus(
    @CurrentOrganization() { organizationId }: OrganizationContext,
  ): Promise<ClosingStatus> {
    return this.closing.status(organizationId);
  }

  @Post('close')
  @HttpCode(204)
  @RequireBusinessPermission('organization:close', { allow: ['member'] })
  close(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @ZodBody(closeOrganizationInput)
    input: z.output<typeof closeOrganizationInput>,
  ): Promise<void> {
    return this.closing.close(organizationId, input);
  }

  @Get('sso')
  @RequireBusinessPermission('member:read', { allow: ['member'] })
  ssoStatus(
    @CurrentOrganization() { organizationId }: OrganizationContext,
  ): Promise<SsoStatus> {
    return this.sso.status(organizationId);
  }

  @Post('sso/requests')
  @ThrottleAuth()
  @RequireBusinessPermission('security:write', { allow: ['member'] })
  requestSso(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @CurrentLogin() login: Login,
    @ZodBody(ssoRequestInput) input: z.output<typeof ssoRequestInput>,
  ): Promise<SupportThreadDetail> {
    return this.support.create(login.userId, {
      id: randomUUID(),
      organizationId,
      subject: '会社のアカウントでのログイン（SSO）の設定',
      body: [
        `ご利用中のサービス: ${SSO_PROVIDERS[input.provider]}`,
        `メールアドレスのドメイン: ${input.domains.join('、')}`,
        input.note ?? '',
      ]
        .filter(Boolean)
        .join('\n'),
      screen: SSO_REQUEST_SCREEN,
    });
  }
}

/** 解約した会社。会社の API は利用できないため、オーナーだった本人の API から操作する */
@Controller('v1/business/me/closed-organizations')
export class ClosedOrganizationsController {
  constructor(
    private readonly closing: ClosingService,
    private readonly exports: DataExportService,
  ) {}

  @Get()
  @RequireBusinessLogin()
  list(@CurrentLogin() login: Login): Promise<ClosedOrganization[]> {
    return this.closing.listClosed(login.userId);
  }

  @Post(':organizationId/export')
  @HttpCode(200)
  @ThrottleAuth()
  @RequireBusinessLogin()
  async export(
    @CurrentLogin() login: Login,
    @IdParam('organizationId') organizationId: string,
    @ZodBody(dataExportInput) { reason }: z.output<typeof dataExportInput>,
  ): Promise<DataExport> {
    await this.closing.assertClosedOwner(login.userId, organizationId);
    assertSecondFactorFor(login, 'guest:export');
    return this.exports.export(organizationId, login.userId, reason);
  }

  @Post(':organizationId/restore')
  @HttpCode(204)
  @RequireBusinessLogin()
  async restore(
    @CurrentLogin() login: Login,
    @IdParam('organizationId') organizationId: string,
  ): Promise<void> {
    await this.closing.assertClosedOwner(login.userId, organizationId);
    assertSecondFactorFor(login, 'organization:close');
    return this.closing.restore(login.userId, organizationId);
  }
}
