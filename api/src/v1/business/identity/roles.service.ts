import { Injectable } from '@nestjs/common';
import type { RoleSummary } from '@shared/contracts/identity';
import {
  BUSINESS_ROLES,
  type BusinessPermission,
  type BusinessRole,
  canChangeOverride,
  CUSTOMIZABLE_ROLES,
  DEFAULT_ROLE_PERMISSIONS,
  permissionsOfRole,
  type RolePermissionOverride,
} from '@shared/domain/permissions';
import {
  AuditService,
  BusinessTransaction,
  forbidden,
  notFound,
  type OrganizationContext,
  type Tx,
} from '../../../core/business';
import { lockPeople } from './people-access';

/** #2194 役割でできること。店長・スタッフ・閲覧だけの 3 つを、会社ごとに足し引きする */
@Injectable()
export class RolesService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  async list(organizationId: string): Promise<RoleSummary[]> {
    const { db } = this.transaction;
    const [overrides, counts] = await Promise.all([
      this.findOverrides(db, organizationId),
      db.$queryRaw<{ role: string; members: number; staff: number }[]>`
        SELECT x.role, count(*) FILTER (WHERE x.kind = 'member')::int AS members,
          count(*) FILTER (WHERE x.kind = 'staff')::int AS staff
        FROM (
          SELECT DISTINCT 'member' AS kind, mr.role, m.id
          FROM business.member_roles mr JOIN business.members m ON m.id = mr.member_id
          WHERE m.organization_id = ${organizationId}::uuid AND m.status = 'active'
          UNION ALL
          SELECT 'staff', f.role, f.id
          FROM business.staff f JOIN business.stores s ON s.id = f.store_id
          WHERE s.organization_id = ${organizationId}::uuid AND f.is_active AND f.pin_hash IS NOT NULL
        ) x GROUP BY x.role`,
    ]);
    return BUSINESS_ROLES.map((role) => {
      const count = counts.find((row) => row.role === role);
      return {
        role,
        permissions: [...permissionsOfRole(role, overrides)],
        overrides: overrides
          .filter((row) => row.role === role)
          .map(({ permission, allowed }) => ({ permission, allowed })),
        isCustomizable: CUSTOMIZABLE_ROLES.includes(role),
        memberCount: count?.members ?? 0,
        staffCount: count?.staff ?? 0,
      };
    });
  }

  /** その役割に持たせる権限の全部を受け取り、既定との差だけを残す */
  async update(
    organization: OrganizationContext,
    userId: string,
    roleName: string,
    permissions: readonly BusinessPermission[],
  ): Promise<void> {
    const { organizationId, permissions: granted } = organization;
    const role = CUSTOMIZABLE_ROLES.find((name) => name === roleName);
    if (!role) throw notFound('NOT_FOUND');
    const wanted = new Set(permissions);
    await this.transaction.run(async (tx) => {
      await lockPeople(tx, organizationId);
      const before = permissionsOfRole(
        role,
        await this.findOverrides(tx, organizationId),
      );
      const added = [...wanted].filter((name) => !before.has(name));
      const removed = [...before].filter((name) => !wanted.has(name));
      if (added.length === 0 && removed.length === 0) return;
      const refused = added.filter(
        (permission) =>
          !canChangeOverride(granted, { role, permission, allowed: true }) &&
          // 外してあった既定の権限を戻すのは、渡せない権限でもよい（自分が持っていれば）
          !(isDefault(role, permission) && granted.has(permission)),
      );
      if (refused.length > 0) {
        throw forbidden('ROLE_NOT_ASSIGNABLE', undefined, {
          permissions: refused,
        });
      }
      const defaults = DEFAULT_ROLE_PERMISSIONS[role];
      const rows = [
        ...[...wanted]
          .filter((permission) => !defaults.includes(permission))
          .map((permission) => ({ permission, allowed: true })),
        ...defaults
          .filter((permission) => !wanted.has(permission))
          .map((permission) => ({ permission, allowed: false })),
      ];
      await tx.role_permission_overrides.deleteMany({
        where: { organization_id: organizationId, role },
      });
      await tx.role_permission_overrides.createMany({
        data: rows.map((row) => ({
          organization_id: organizationId,
          role,
          ...row,
          updated_by: userId,
        })),
      });
      await this.audit.record(tx, {
        organizationId,
        action: 'role.permissions_changed',
        targetType: 'role',
        targetId: role,
        detail: {
          role,
          added,
          removed,
          addedCount: added.length,
          removedCount: removed.length,
        },
      });
    });
  }

  private async findOverrides(
    db: Pick<Tx, 'role_permission_overrides'>,
    organizationId: string,
  ): Promise<RolePermissionOverride[]> {
    const rows = await db.role_permission_overrides.findMany({
      where: { organization_id: organizationId },
      orderBy: [{ role: 'asc' }, { permission: 'asc' }],
      select: { role: true, permission: true, allowed: true },
    });
    return rows as RolePermissionOverride[];
  }
}

const isDefault = (role: BusinessRole, permission: BusinessPermission) =>
  DEFAULT_ROLE_PERMISSIONS[role].includes(permission);
