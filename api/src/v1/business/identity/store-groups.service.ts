import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  storeGroupInput,
  StoreGroupSummary,
} from '@shared/contracts/identity';
import type { z } from 'zod';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type Tx,
} from '../../../core/business';
import { lockPeople } from './people-access';

type Input = z.output<typeof storeGroupInput>;

/** #2194 店舗グループ（地域・ブランド）。役割をまとめて付ける先と、満席の案内を回し合う範囲になる */
@Injectable()
export class StoreGroupsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  async list(organizationId: string): Promise<StoreGroupSummary[]> {
    const rows = await this.transaction.db.store_groups.findMany({
      where: { organization_id: organizationId },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      include: {
        store_group_members: { select: { store_id: true } },
        member_roles: {
          where: { members: { status: { not: 'removed' } } },
          select: { member_id: true },
        },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      sharesAvailability: row.shares_availability,
      storeIds: row.store_group_members.map((member) => member.store_id),
      memberCount: new Set(row.member_roles.map((role) => role.member_id)).size,
    }));
  }

  async create(organizationId: string, input: Input): Promise<{ id: string }> {
    const id = input.id ?? randomUUID();
    await this.transaction.run(async (tx) => {
      await lockPeople(tx, organizationId);
      const { count } = await tx.store_groups.createMany({
        data: {
          id,
          organization_id: organizationId,
          name: input.name,
          shares_availability: input.sharesAvailability,
        },
        skipDuplicates: true,
      });
      if (count === 0) {
        const mine = await tx.store_groups.count({
          where: { id, organization_id: organizationId },
        });
        if (mine === 0) throw conflict('ALREADY_EXISTS');
        return;
      }
      await this.putStores(tx, organizationId, id, input.storeIds);
      await this.record(tx, organizationId, 'store_group.created', id, {
        storeCount: input.storeIds.length,
      });
    });
    return { id };
  }

  async update(
    organizationId: string,
    groupId: string,
    input: Input,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      await lockPeople(tx, organizationId);
      const { count } = await tx.store_groups.updateMany({
        where: { id: groupId, organization_id: organizationId },
        data: {
          name: input.name,
          shares_availability: input.sharesAvailability,
          updated_at: new Date(),
        },
      });
      if (count === 0) throw notFound('STORE_GROUP_NOT_FOUND');
      await tx.store_group_members.deleteMany({ where: { group_id: groupId } });
      await this.putStores(tx, organizationId, groupId, input.storeIds);
      await this.record(tx, organizationId, 'store_group.updated', groupId, {
        storeCount: input.storeIds.length,
      });
    });
  }

  /** 役割の付いている店舗グループは消せない。消すと、その人たちが何の知らせも無く店に入れなくなる */
  async delete(organizationId: string, groupId: string): Promise<void> {
    await this.transaction.run(async (tx) => {
      await lockPeople(tx, organizationId);
      const group = await tx.store_groups.findFirst({
        where: { id: groupId, organization_id: organizationId },
        select: { id: true },
      });
      if (!group) throw notFound('STORE_GROUP_NOT_FOUND');
      const [memberCount, invitationCount] = await Promise.all([
        tx.member_roles.count({ where: { group_id: groupId } }),
        tx.invitation_roles.count({
          where: {
            group_id: groupId,
            invitations: { status: 'pending', expires_at: { gt: new Date() } },
          },
        }),
      ]);
      if (memberCount + invitationCount > 0) {
        throw conflict('STORE_GROUP_IN_USE', undefined, {
          memberCount,
          invitationCount,
        });
      }
      await tx.store_groups.delete({
        where: { id: groupId },
        select: { id: true },
      });
      await this.record(tx, organizationId, 'store_group.deleted', groupId, {});
    });
  }

  private async putStores(
    tx: Tx,
    organizationId: string,
    groupId: string,
    storeIds: readonly string[],
  ): Promise<void> {
    const unique = [...new Set(storeIds)];
    const mine = await tx.stores.count({
      where: { id: { in: unique }, organization_id: organizationId },
    });
    if (mine !== unique.length) throw notFound('STORE_NOT_FOUND');
    await tx.store_group_members.createMany({
      data: unique.map((storeId) => ({ group_id: groupId, store_id: storeId })),
    });
  }

  private record(
    tx: Tx,
    organizationId: string,
    action: string,
    targetId: string,
    detail: Record<string, number>,
  ): Promise<void> {
    return this.audit.record(tx, {
      organizationId,
      action,
      targetType: 'store_group',
      targetId,
      detail,
    });
  }
}
