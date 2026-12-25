import { Injectable } from '@nestjs/common';
import type { Me, StoreStatus, StoreSummary } from '@shared/contracts/identity';
import { INBOX_NOTICE_KINDS } from '@shared/domain/ledger/types';
import {
  BUSINESS_PERMISSIONS,
  highestRole,
  type BusinessPermission,
  type MemberRole,
  resolvePermissions,
  type RolePermissionOverride,
} from '@shared/domain/permissions';
import { BusinessTransaction, type StoreContext } from '../../../core/business';
import type { BusinessRequest } from '../../../core/business/access.rule';
import { openFeatures } from '../../../core/business/access.repository';

type Context = NonNullable<BusinessRequest['business']>;

type StoreRow = {
  id: string;
  name: string;
  organization_id: string;
  status: 'active' | 'paused' | 'closed';
  verification_status: string;
  is_demo: boolean;
  timezone: string;
  day_end_hour: number;
  open_inbox_count: number;
  group_ids: string[];
  features: { flag: string; enabled: boolean }[];
};

/** #2194 「自分に見える店と、そこで何ができるか」。画面の出し分けの材料はこれだけ */
@Injectable()
export class MeService {
  constructor(private readonly transaction: BusinessTransaction) {}

  async ofUser(login: NonNullable<Context['login']>): Promise<Me> {
    const { userId, email, state } = login;
    const db = this.transaction.db;
    const [members, operator] = await Promise.all([
      db.members.findMany({
        where: {
          user_id: userId,
          status: 'active',
          organizations: { status: { not: 'closed' } },
        },
        orderBy: { created_at: 'asc' },
        select: {
          display_name: true,
          member_roles: {
            select: { role: true, store_id: true, group_id: true },
          },
          organizations: {
            select: {
              id: true,
              name: true,
              require_mfa: true,
              role_permission_overrides: {
                select: { role: true, permission: true, allowed: true },
              },
            },
          },
        },
      }),
      db.operators.findUnique({
        where: { user_id: userId },
        select: { role: true },
      }),
    ]);
    const stores = await this.findStores(
      { organizationIds: members.map((member) => member.organizations.id) },
      userId,
    );
    const access = members.map((member) => ({
      organization: member.organizations,
      overrides: member.organizations
        .role_permission_overrides as RolePermissionOverride[],
      roles: member.member_roles.map(
        ({ role, store_id, group_id }) =>
          ({ role, storeId: store_id, groupId: group_id }) as MemberRole,
      ),
    }));
    return {
      user: { id: userId, email, name: members[0]?.display_name ?? null },
      secondFactor: {
        isEnrolled: state.isEnrolled,
        isRequired: members.some((member) => member.organizations.require_mfa),
        verifiedAt: state.verifiedAt
          ? new Date(state.verifiedAt).toISOString()
          : null,
      },
      organizations: access.map(({ organization, roles, overrides }) => ({
        id: organization.id,
        name: organization.name,
        permissions: [...resolvePermissions(roles, overrides, null)],
      })),
      stores: access.flatMap(({ organization, roles, overrides }) =>
        stores
          .filter((store) => store.organization_id === organization.id)
          .map((store) =>
            toSummary(
              store,
              organization.name,
              resolvePermissions(roles, overrides, store.id, store.group_ids),
              highestRole(roles, store.id, store.group_ids),
            ),
          )
          // 担当でない店は、名前も見せない
          .filter((store) => store.permissions.length > 0),
      ),
      isOperator: operator !== null,
    };
  }

  /** 共用端末。店は 1 つで、permissions は「PIN を通せば、この端末でできること」（店長の許しが要るものも含む） */
  async ofDevice(
    context: Context,
    device: { id: string; name: string },
  ): Promise<Me> {
    const store = context.store as StoreContext;
    const [[row], organization] = await Promise.all([
      this.findStores({ storeId: store.storeId }, null),
      this.transaction.db.organizations.findUniqueOrThrow({
        where: { id: store.organizationId },
        select: { name: true },
      }),
    ]);
    return {
      user: { id: device.id, email: null, name: device.name },
      secondFactor: { isEnrolled: false, isRequired: false, verifiedAt: null },
      organizations: [],
      stores: [
        toSummary(
          row,
          organization.name,
          new Set(
            BUSINESS_PERMISSIONS.filter(
              (permission) => context.deviceAccess?.(permission) !== 'deny',
            ),
          ),
          null,
        ),
      ],
      isOperator: false,
    };
  }

  private findStores(
    where: { organizationIds: string[] } | { storeId: string },
    userId: string | null,
  ): Promise<StoreRow[]> {
    const organizationIds =
      'organizationIds' in where ? where.organizationIds : [];
    const storeId = 'storeId' in where ? where.storeId : null;
    if (storeId === null && organizationIds.length === 0) {
      return Promise.resolve([]);
    }
    // restaurants は search_path で解決する（既存の表。環境でスキーマ名が違う）
    return this.transaction.db.$queryRaw<StoreRow[]>`
      SELECT s.id, COALESCE(s.display_name, r.name) AS name, s.organization_id, s.status,
        s.verification_status, s.is_demo, s.timezone,
        COALESCE(b.day_end_hour, 29) AS day_end_hour,
        (SELECT count(*)::int FROM booking.inbox_items i
           WHERE i.store_id = s.id AND i.status = 'open'
             AND i.kind <> ALL(${[...INBOX_NOTICE_KINDS]})) AS open_inbox_count,
        ARRAY(SELECT g.group_id FROM business.store_group_members g WHERE g.store_id = s.id) AS group_ids,
        COALESCE((SELECT json_agg(json_build_object('flag', f.flag, 'enabled', f.enabled))
           FROM business.feature_flags f
           WHERE (f.store_id IS NULL OR f.store_id = s.id)
             AND (f.user_id IS NULL OR f.user_id = ${userId}::uuid)), '[]'::json) AS features
      FROM business.stores s
      LEFT JOIN restaurants r ON r.id = s.restaurant_id
      LEFT JOIN booking.store_settings b ON b.store_id = s.id
      WHERE s.organization_id = ANY(${organizationIds}::uuid[]) OR s.id = ${storeId}::uuid
      ORDER BY s.created_at, s.id`;
  }
}

function toSummary(
  row: StoreRow,
  organizationName: string,
  permissions: ReadonlySet<BusinessPermission>,
  role: StoreSummary['role'],
): StoreSummary {
  return {
    id: row.id,
    name: row.name,
    organizationId: row.organization_id,
    organizationName,
    status: toStatus(row),
    role,
    permissions: [...permissions],
    features: [...openFeatures(row.features)],
    timeZone: row.timezone,
    dayEndHour: row.day_end_hour,
    openInboxCount: row.open_inbox_count,
  };
}

function toStatus(row: StoreRow): StoreStatus {
  if (row.status !== 'active') return row.status;
  if (row.is_demo) return 'practice';
  return row.verification_status === 'verified' ? 'active' : 'unverified';
}
