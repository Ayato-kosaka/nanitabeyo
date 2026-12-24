import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  createStoreInput,
  CreateOrganizationInput,
  MemberSummary,
  OrganizationSummary,
  RestaurantCandidate,
  RoleSummary,
} from '@shared/contracts/identity';
import {
  BUSINESS_ROLES,
  type BusinessPermission,
  type BusinessRole,
  CUSTOMIZABLE_ROLES,
  permissionsOfRole,
  type RolePermissionOverride,
} from '@shared/domain/permissions';
import type { z } from 'zod';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
} from '../../../core/business';
import { PracticeStore } from '../../../core/ledger';
import { isSubstringIndexable } from '../../restaurants/restaurant-name-match-mode';

const CANDIDATES = 20;

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
    private readonly practiceStore: PracticeStore,
  ) {}

  /** 事業者を作り、作った人をオーナーにする。同じ ID の送り直しは、前の結果をそのまま返す */
  async create(
    user: { userId: string; email: string | null },
    input: CreateOrganizationInput,
  ): Promise<OrganizationSummary> {
    const id = input.id ?? randomUUID();
    return this.transaction.run(async (tx) => {
      const { count } = await tx.organizations.createMany({
        data: {
          id,
          name: input.name,
          kind: input.kind,
          contact_email: input.contactEmail ?? user.email,
          contact_phone: input.contactPhone ?? null,
          created_by: user.userId,
        },
        skipDuplicates: true,
      });
      if (count === 0) {
        const existing = await tx.organizations.findFirst({
          where: { id, created_by: user.userId },
          select: { id: true, name: true },
        });
        if (!existing) throw conflict('ALREADY_EXISTS');
        return existing;
      }
      await tx.members.create({
        data: {
          organization_id: id,
          user_id: user.userId,
          display_name: input.memberName,
          email: user.email,
          member_roles: { create: { role: 'owner' } },
        },
        select: { id: true },
      });
      await this.audit.record(tx, {
        organizationId: id,
        action: 'organization.created',
        targetType: 'organization',
        targetId: id,
      });
      return { id, name: input.name };
    });
  }

  /** 店舗マスターから自分の店を選ぶ。Google Places は呼ばない */
  async searchRestaurants(query: string): Promise<RestaurantCandidate[]> {
    const escaped = query.replace(/[\\%_]/g, '\\$&');
    // 2 文字以下の中間一致は索引が効かず全件を読む（restaurant-name-match-mode.ts）
    const matches = isSubstringIndexable(query)
      ? Prisma.sql`r.name ILIKE ${`%${escaped}%`}`
      : Prisma.sql`r.name ILIKE ${`${escaped}%`}`;
    const rows = await this.transaction.db.$queryRaw<
      {
        id: string;
        name: string;
        address: string | null;
        is_verified: boolean;
      }[]
    >`
      SELECT r.id, r.name, r.address, EXISTS (
        SELECT 1 FROM business.stores s
        WHERE s.restaurant_id = r.id AND s.verification_status = 'verified') AS is_verified
      FROM (SELECT * FROM restaurants r WHERE ${matches} LIMIT 200) r
      ORDER BY length(r.name), r.name, r.id
      LIMIT ${CANDIDATES}`;
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      address: row.address,
      isVerifiedByOther: row.is_verified,
    }));
  }

  async createStore(
    organizationId: string,
    input: z.output<typeof createStoreInput>,
  ): Promise<{ id: string }> {
    const id = input.id ?? randomUUID();
    if (!isTimeZone(input.timeZone)) throw notFound('TIME_ZONE_NOT_FOUND');
    await this.transaction.run(async (tx) => {
      // 同じ店を 2 回登録しないよう、事業者の行で順番に並べる
      await tx.$queryRaw`SELECT 1 FROM business.organizations WHERE id = ${organizationId}::uuid FOR UPDATE`;
      if (input.restaurantId) {
        const restaurant = await tx.restaurants.findUnique({
          where: { id: input.restaurantId },
          select: {
            id: true,
            stores: {
              where: {
                id: { not: id },
                organization_id: organizationId,
                status: { not: 'closed' },
              },
              select: { id: true },
            },
          },
        });
        if (!restaurant) throw notFound('RESTAURANT_NOT_FOUND');
        if (restaurant.stores.length > 0) {
          throw conflict('STORE_ALREADY_REGISTERED', undefined, {
            storeId: restaurant.stores[0].id,
          });
        }
      }
      const { count } = await tx.stores.createMany({
        data: {
          id,
          organization_id: organizationId,
          restaurant_id: input.restaurantId ?? null,
          display_name: input.displayName ?? null,
          // 認証前の値。店舗マスターへは、店の人だと確かめてから写す
          draft_links: input.phone ? { phone: input.phone } : undefined,
          timezone: input.timeZone,
          is_demo: input.isDemo,
        },
        skipDuplicates: true,
      });
      if (count === 0) {
        // 同じ ID の送り直しなら 1 回目のまま。別の事業者の店の ID なら断る
        const mine = await tx.stores.count({
          where: { id, organization_id: organizationId },
        });
        if (mine === 0) throw conflict('ALREADY_EXISTS');
        return;
      }
      // 台帳の口は «必ず 1 行ある» を前提にする
      await tx.store_settings.create({
        data: { store_id: id },
        select: { store_id: true },
      });
      await tx.store_sync.create({
        data: { store_id: id },
        select: { store_id: true },
      });
      if (input.isDemo) await this.practiceStore.fill(tx, id);
      await this.audit.record(tx, {
        organizationId,
        storeId: id,
        action: 'store.created',
        targetType: 'store',
        targetId: id,
        detail: {
          isDemo: input.isDemo,
          restaurantId: input.restaurantId ?? null,
        },
      });
    });
    return { id };
  }

  async listMembers(
    organizationId: string,
    myUserId: string,
  ): Promise<MemberSummary[]> {
    const members = await this.transaction.db.members.findMany({
      where: { organization_id: organizationId, status: { not: 'removed' } },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        user_id: true,
        display_name: true,
        email: true,
        status: true,
        last_active_at: true,
        member_roles: {
          select: { role: true, store_id: true, group_id: true },
        },
      },
    });
    return members.map((member) => ({
      id: member.id,
      name: member.display_name,
      email: member.email,
      status: member.status as MemberSummary['status'],
      lastActiveAt: member.last_active_at?.toISOString() ?? null,
      roles: member.member_roles.map((row) => ({
        role: row.role as BusinessRole,
        storeId: row.store_id,
        groupId: row.group_id,
      })),
      isMe: member.user_id === myUserId,
    }));
  }

  async listRoles(organizationId: string): Promise<RoleSummary[]> {
    const rows = await this.transaction.db.role_permission_overrides.findMany({
      where: { organization_id: organizationId },
      orderBy: [{ role: 'asc' }, { permission: 'asc' }],
      select: { role: true, permission: true, allowed: true },
    });
    const overrides = rows as RolePermissionOverride[];
    return BUSINESS_ROLES.map((role) => ({
      role,
      permissions: [...permissionsOfRole(role, overrides)],
      overrides: overrides
        .filter((row) => row.role === role)
        .map(({ permission, allowed }) => ({
          permission: permission satisfies BusinessPermission,
          allowed,
        })),
      isCustomizable: CUSTOMIZABLE_ROLES.includes(role),
    }));
  }
}

function isTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
