import { Controller, Get, HttpCode, Post } from '@nestjs/common';
import {
  type AuditExport,
  type AuditLogEntry,
  exportAuditLogsInput,
  listAuditLogsInput,
} from '@shared/contracts/audit';
import type { Page } from '@shared/contracts/common';
import type { z } from 'zod';
import {
  type BusinessRequest,
  CurrentLogin,
  CurrentOrganization,
  CurrentStore,
  type OrganizationContext,
  RequireBusinessPermission,
  type StoreContext,
  ZodBody,
  ZodQuery,
} from '../../../core/business';
import { AuditLogService } from './audit-log.service';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;
type ListInput = z.output<typeof listAuditLogsInput>;
type ExportInput = z.output<typeof exportAuditLogsInput>;

/** #2194 操作の履歴。会社の APIは全店ぶん、店の APIはその店ぶんだけ（1 店だけの店長が見る） */
@Controller('v1/business')
export class AuditLogController {
  constructor(private readonly logs: AuditLogService) {}

  @Get('organizations/:organizationId/audit-logs')
  @RequireBusinessPermission('audit:read', { allow: ['member'] })
  ofOrganization(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @CurrentLogin() { userId }: Login,
    @ZodQuery(listAuditLogsInput) input: ListInput,
  ): Promise<Page<AuditLogEntry>> {
    return this.logs.list({ organizationId, storeId: null, userId }, input);
  }

  @Post('organizations/:organizationId/audit-logs/export')
  @HttpCode(200)
  @RequireBusinessPermission('audit:read', { allow: ['member'] })
  exportOrganization(
    @CurrentOrganization() { organizationId }: OrganizationContext,
    @CurrentLogin() { userId }: Login,
    @ZodBody(exportAuditLogsInput) input: ExportInput,
  ): Promise<AuditExport> {
    return this.logs.export({ organizationId, storeId: null, userId }, input);
  }

  @Get('stores/:storeId/audit-logs')
  @RequireBusinessPermission('audit:read', { allow: ['member'] })
  ofStore(
    @CurrentStore() { organizationId, storeId }: StoreContext,
    @CurrentLogin() { userId }: Login,
    @ZodQuery(listAuditLogsInput) input: ListInput,
  ): Promise<Page<AuditLogEntry>> {
    return this.logs.list({ organizationId, storeId, userId }, input);
  }

  @Post('stores/:storeId/audit-logs/export')
  @HttpCode(200)
  @RequireBusinessPermission('audit:read', { allow: ['member'] })
  exportStore(
    @CurrentStore() { organizationId, storeId }: StoreContext,
    @CurrentLogin() { userId }: Login,
    @ZodBody(exportAuditLogsInput) input: ExportInput,
  ): Promise<AuditExport> {
    return this.logs.export({ organizationId, storeId, userId }, input);
  }
}
