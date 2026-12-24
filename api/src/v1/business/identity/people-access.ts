import type { RoleAssignment } from '@shared/contracts/identity';
import {
  type BusinessPermission,
  canGiveRole,
  type MemberRole,
  permissionsOfRole,
  resolvePermissions,
  type RolePermissionOverride,
} from '@shared/domain/permissions';
import { forbidden, notFound, type Tx } from '../../../core/business';

/**
 * #2194 「この人は、誰に・どの範囲で・何を渡せるか」。招待と役割の変更が同じものを使う。
 *
 * 【設計】ガードの権限は API を呼べるかまで。渡せるかは **付ける先の範囲** で決まる
 * （1 店の店長が、別の店や全店の役割を付けられないように）ので、役割そのものから求め直す。
 */
export class PeopleAccess {
  private constructor(
    private readonly actorRoles: readonly MemberRole[],
    readonly overrides: readonly RolePermissionOverride[],
    /** 店 → 入っている店舗グループ。鍵に無い店は、この事業者の店ではない */
    private readonly groupIdsByStore: ReadonlyMap<string, readonly string[]>,
    private readonly groupIds: ReadonlySet<string>,
  ) {}

  static async load(
    tx: Pick<
      Tx,
      'stores' | 'store_groups' | 'member_roles' | 'role_permission_overrides'
    >,
    organizationId: string,
    actorUserId: string,
  ): Promise<PeopleAccess> {
    const [roles, overrides, stores, groups] = await Promise.all([
      tx.member_roles.findMany({
        where: {
          members: {
            organization_id: organizationId,
            user_id: actorUserId,
            status: 'active',
          },
        },
        select: { role: true, store_id: true, group_id: true },
      }),
      tx.role_permission_overrides.findMany({
        where: { organization_id: organizationId },
        select: { role: true, permission: true, allowed: true },
      }),
      tx.stores.findMany({
        where: { organization_id: organizationId },
        select: {
          id: true,
          store_group_members: { select: { group_id: true } },
        },
      }),
      tx.store_groups.findMany({
        where: { organization_id: organizationId },
        select: { id: true },
      }),
    ]);
    return new PeopleAccess(
      roles.map(toAssignment),
      overrides as RolePermissionOverride[],
      new Map(
        stores.map((store) => [
          store.id,
          store.store_group_members.map((row) => row.group_id),
        ]),
      ),
      new Set(groups.map((group) => group.id)),
    );
  }

  /** その範囲で、操作している人ができること */
  private grantedAt({
    storeId,
    groupId,
  }: Pick<
    RoleAssignment,
    'storeId' | 'groupId'
  >): ReadonlySet<BusinessPermission> {
    if (storeId !== null) {
      return resolvePermissions(
        this.actorRoles,
        this.overrides,
        storeId,
        this.groupIdsByStore.get(storeId) ?? [],
      );
    }
    // 店舗グループの全部の店でできること = 全店の役割か、同じ店舗グループの役割で持っているもの
    return groupId === null
      ? resolvePermissions(this.actorRoles, this.overrides, null)
      : resolvePermissions(this.actorRoles, this.overrides, '', [groupId]);
  }

  /** 自分に無い権限は渡せない。ほかの事業者の店・店舗グループは「無い」と返す */
  assertCanGive(roles: readonly RoleAssignment[]): void {
    for (const row of roles) {
      if (row.storeId !== null && !this.groupIdsByStore.has(row.storeId)) {
        throw notFound('STORE_NOT_FOUND');
      }
      if (row.groupId !== null && !this.groupIds.has(row.groupId)) {
        throw notFound('STORE_GROUP_NOT_FOUND');
      }
      if (!canGiveRole(this.grantedAt(row), row.role, this.overrides)) {
        throw forbidden('ROLE_NOT_ASSIGNABLE', undefined, { role: row.role });
      }
    }
  }

  canGive(roles: readonly RoleAssignment[]): boolean {
    return roles.every((row) =>
      canGiveRole(this.grantedAt(row), row.role, this.overrides),
    );
  }

  /** 相手がいま持っている権限を、その範囲で全部自分も持っているか。強い人を弱い人が止められないように */
  covers(roles: readonly RoleAssignment[]): boolean {
    return roles.every((row) => {
      const granted = this.grantedAt(row);
      return [...permissionsOfRole(row.role, this.overrides)].every(
        (permission) => granted.has(permission),
      );
    });
  }

  groupIdsOf = (storeId: string) => this.groupIdsByStore.get(storeId) ?? [];
}

export const toAssignment = (row: {
  role: string;
  store_id: string | null;
  group_id: string | null;
}): RoleAssignment => ({
  role: row.role as RoleAssignment['role'],
  storeId: row.store_id,
  groupId: row.group_id,
});
export const toRoleRow = (row: RoleAssignment) => ({
  role: row.role,
  store_id: row.storeId,
  group_id: row.groupId,
});

/** 人の出入りは、事業者ごとに 1 つずつ。2 人のオーナーが同時に互いを外す・同じ人を 2 回招くのを防ぐ */
export async function lockPeople(
  tx: Tx,
  organizationId: string,
): Promise<void> {
  await tx.$queryRaw`
    SELECT 1 FROM business.organizations WHERE id = ${organizationId}::uuid FOR NO KEY UPDATE`;
}
