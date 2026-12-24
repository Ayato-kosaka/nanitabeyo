import { Injectable } from '@nestjs/common';
import type {
  endMemberInput,
  MemberSummary,
  RoleAssignment,
  updateMemberInput,
} from '@shared/contracts/identity';
import { hasActiveOwner } from '@shared/domain/permissions';
import type { z } from 'zod';
import {
  AuditService,
  BusinessException,
  BusinessTransaction,
  conflict,
  forbidden,
  notFound,
  readDbError,
  type Tx,
} from '../../../core/business';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  lockPeople,
  PeopleAccess,
  toAssignment,
  toRoleRow,
} from './people-access';
import { endStaffSessions, markStaffLeft } from './staff.service';

type Actor = { organizationId: string; userId: string };
type EndInput = z.output<typeof endMemberInput>;
type Target = {
  id: string;
  userId: string;
  name: string;
  status: MemberSummary['status'];
  roles: RoleAssignment[];
};

/** #2194 事業者に入っている人。役割・停止・退職 */
@Injectable()
export class MembersService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  /** storeId を渡すと、その店に入れる人だけ（全店の役割の人も含む） */
  async list(actor: Actor, storeId?: string): Promise<MemberSummary[]> {
    const { db } = this.transaction;
    const access = await PeopleAccess.load(
      db,
      actor.organizationId,
      actor.userId,
    );
    const members = await db.members.findMany({
      where: {
        organization_id: actor.organizationId,
        status: { not: 'removed' },
        ...(storeId
          ? {
              member_roles: {
                some: {
                  OR: [
                    { store_id: storeId },
                    { group_id: { in: [...access.groupIdsOf(storeId)] } },
                    { store_id: null, group_id: null },
                  ],
                },
              },
            }
          : {}),
      },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        user_id: true,
        display_name: true,
        email: true,
        status: true,
        member_roles: {
          select: { role: true, store_id: true, group_id: true },
          orderBy: { created_at: 'asc' },
        },
      },
    });
    const userIds = members.map((member) => member.user_id);
    const activity = await db.$queryRaw<
      {
        user_id: string;
        last_seen_at: Date | null;
        has_factor: boolean;
        key_count: number;
      }[]
    >`
      SELECT p.user_id,
        (SELECT max(ms.last_seen_at) FROM business.member_sessions ms WHERE ms.user_id = p.user_id) AS last_seen_at,
        EXISTS (SELECT 1 FROM business.second_factors sf
          WHERE sf.user_id = p.user_id AND sf.verified_at IS NOT NULL) AS has_factor,
        (SELECT count(*)::int FROM business.api_keys k JOIN business.stores s ON s.id = k.store_id
          WHERE k.created_by = p.user_id AND s.organization_id = ${actor.organizationId}::uuid
            AND k.revoked_at IS NULL AND (k.expires_at IS NULL OR k.expires_at > now())) AS key_count
      FROM unnest(${userIds}::uuid[]) AS p(user_id)`;
    const activityOf = new Map(activity.map((row) => [row.user_id, row]));
    return members.map((member) => {
      const roles = member.member_roles.map(toAssignment);
      const isMe = member.user_id === actor.userId;
      const seen = activityOf.get(member.user_id);
      return {
        id: member.id,
        name: member.display_name,
        email: member.email,
        status: member.status as MemberSummary['status'],
        lastActiveAt: seen?.last_seen_at?.toISOString() ?? null,
        roles,
        isMe,
        hasSecondFactor: seen?.has_factor ?? false,
        connectionKeyCount: seen?.key_count ?? 0,
        canEdit: !isMe && access.covers(roles),
      };
    });
  }

  async update(
    actor: Actor,
    memberId: string,
    input: z.output<typeof updateMemberInput>,
  ): Promise<void> {
    await this.change(actor, memberId, async (tx, target, access) => {
      const { name, roles } = input;
      if (name !== undefined && name !== target.name) {
        await tx.members.update({
          where: { id: memberId },
          data: { display_name: name, ...touched() },
          select: { id: true },
        });
        await this.record(tx, actor, 'member.updated', memberId);
      }
      if (!roles || isSameRoles(target.roles, roles)) return;
      // すでに付いているものは、付けた人が別にいる。新しく足すぶんだけを確かめる
      const kept = new Set(target.roles.map(keyOf));
      access.assertCanGive(roles.filter((row) => !kept.has(keyOf(row))));
      if (target.status === 'active') {
        await this.assertOwnerRemains(
          tx,
          actor.organizationId,
          target.id,
          roles,
        );
      }
      await tx.member_roles.deleteMany({ where: { member_id: memberId } });
      await tx.member_roles.createMany({
        data: roles.map((row) => ({ member_id: memberId, ...toRoleRow(row) })),
      });
      await tx.members.update({
        where: { id: memberId },
        data: touched(),
        select: { id: true },
      });
      await this.record(tx, actor, 'member.role_changed', memberId, {
        rolesBefore: target.roles.map((row) => row.role),
        rolesAfter: roles.map((row) => row.role),
      });
    });
  }

  /** 戻せる停止。役割は残し、入り口だけを全部閉じる */
  async suspend(
    actor: Actor,
    memberId: string,
    { reason }: EndInput,
  ): Promise<void> {
    await this.change(actor, memberId, async (tx, target) => {
      if (target.status === 'suspended') return;
      await this.assertOwnerRemains(tx, actor.organizationId, target.id, []);
      await tx.members.update({
        where: { id: memberId },
        data: { status: 'suspended', ...touched() },
        select: { id: true },
      });
      await this.closeDoors(tx, actor, target, 'member_suspended');
      await tx.staff.updateMany({
        where: { member_id: memberId, is_active: true },
        data: { is_active: false, updated_at: new Date() },
      });
      await tx.alert_recipients.updateMany({
        where: { member_id: memberId, stopped_at: null },
        data: { stopped_at: new Date(), stop_reason: 'member_suspended' },
      });
      await this.record(tx, actor, 'member.suspended', memberId, { reason });
    });
  }

  async resume(actor: Actor, memberId: string): Promise<void> {
    await this.change(actor, memberId, async (tx, target) => {
      if (target.status === 'active') return;
      await tx.members.update({
        where: { id: memberId },
        data: { status: 'active', ...touched() },
        select: { id: true },
      });
      await tx.staff.updateMany({
        where: { member_id: memberId, is_active: false, left_on: null },
        data: { is_active: true, updated_at: new Date() },
      });
      await tx.alert_recipients.updateMany({
        where: { member_id: memberId, stop_reason: 'member_suspended' },
        data: { stopped_at: null, stop_reason: null },
      });
      await this.record(tx, actor, 'member.resumed', memberId);
    });
  }

  /** 外す。もう一度入れるには招待し直す */
  async remove(
    actor: Actor,
    memberId: string,
    { reason }: EndInput,
  ): Promise<void> {
    await this.change(actor, memberId, (tx, target) =>
      this.end(tx, actor, target, 'member.removed', { reason }),
    );
  }

  /** 自分から会社を抜ける */
  async leave(actor: Actor): Promise<void> {
    await this.transaction.run(async (tx) => {
      await lockPeople(tx, actor.organizationId);
      const target = await this.findTarget(tx, actor.organizationId, {
        user_id: actor.userId,
        status: 'active',
      });
      if (!target) throw notFound('ORGANIZATION_NOT_FOUND');
      await this.end(tx, actor, target, 'organization.left', {}, target);
    });
  }

  /** オーナーの移譲から。会社全体の役割 1 つに置き換える */
  async replaceRoles(
    tx: Tx,
    memberId: string,
    role: 'owner' | 'admin',
  ): Promise<void> {
    await tx.member_roles.deleteMany({ where: { member_id: memberId } });
    await tx.member_roles.create({
      data: { member_id: memberId, role },
      select: { id: true },
    });
    await tx.members.update({
      where: { id: memberId },
      data: touched(),
      select: { id: true },
    });
  }

  /** 移譲したあと、会社から外れることを選んだ人 */
  async endAfterTransfer(
    tx: Tx,
    organizationId: string,
    memberId: string,
  ): Promise<void> {
    const target = await this.findTarget(tx, organizationId, { id: memberId });
    if (!target) return;
    const actor = { organizationId, userId: target.userId };
    await this.end(tx, actor, target, 'member.removed', {
      reason: 'owner_transfer',
    });
  }

  /**
   * 一般向けアプリの退会の前に、店舗向けの所属を片付ける。会社の唯一のオーナーなら断る。
   *
   * 【設計】ログインは一般向けと共通なので、そのまま消すと、だれも入れない会社が残る。
   * 店舗向けの表がまだ無い環境では、所属が無いのと同じに扱う（退会を止めない）。
   */
  async withdraw(userId: string): Promise<void> {
    let organizationIds: string[];
    try {
      const rows = await this.transaction.db.members.findMany({
        where: { user_id: userId, status: { not: 'removed' } },
        select: { organization_id: true },
        orderBy: { created_at: 'asc' },
      });
      organizationIds = rows.map((row) => row.organization_id);
    } catch (error) {
      if (isMissingTable(error)) return;
      throw error;
    }
    if (organizationIds.length === 0) return;
    // 1 つでも断るなら、どの会社からも外さない
    await this.transaction.run(async (tx) => {
      for (const organizationId of organizationIds.sort()) {
        await lockPeople(tx, organizationId);
        const target = await this.findTarget(tx, organizationId, {
          user_id: userId,
          status: { not: 'removed' },
        });
        if (!target) continue;
        const actor = { organizationId, userId };
        try {
          await this.end(tx, actor, target, 'organization.left', {}, target);
        } catch (error) {
          if (error instanceof BusinessException && error.code === 'LAST_OWNER')
            throw conflict('BUSINESS_OWNER_TRANSFER_REQUIRED');
          throw error;
        }
      }
    });
  }

  /**
   * 認証アプリも復旧コードもなくした人の二段階を外す。次に入ったとき、設定し直す。
   *
   * 【設計】二段階は「人」に付いていて、会社ごとではない。ほかの会社にも入っている人の分を
   * 1 つの会社の判断で外すと、その会社の人がほかの会社の入り口まで弱くできる。運営が本人を確かめる。
   */
  async resetSecondFactor(actor: Actor, memberId: string): Promise<void> {
    await this.change(actor, memberId, async (tx, target) => {
      const others = await tx.members.count({
        where: {
          user_id: target.userId,
          organization_id: { not: actor.organizationId },
          status: { not: 'removed' },
        },
      });
      if (others > 0) throw conflict('MEMBER_IN_OTHER_ORGANIZATION');
      await tx.second_factors.deleteMany({ where: { user_id: target.userId } });
      await tx.recovery_codes.deleteMany({ where: { user_id: target.userId } });
      await revokeLogins(tx, target.userId, 'second_factor_reset');
      await this.record(tx, actor, 'member.second_factor_reset', memberId);
    });
  }

  // ---- 内側 ----

  /** 自分・自分より強い人は変えられない、を 1 か所で確かめてから変える */
  private async change(
    actor: Actor,
    memberId: string,
    work: (tx: Tx, target: Target, access: PeopleAccess) => Promise<void>,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      await lockPeople(tx, actor.organizationId);
      const target = await this.findTarget(tx, actor.organizationId, {
        id: memberId,
        status: { not: 'removed' },
      });
      if (!target) throw notFound('MEMBER_NOT_FOUND');
      if (target.userId === actor.userId) throw conflict('CANNOT_CHANGE_SELF');
      const access = await PeopleAccess.load(
        tx,
        actor.organizationId,
        actor.userId,
      );
      if (!access.covers(target.roles)) throw forbidden('MEMBER_NOT_EDITABLE');
      await work(tx, target, access);
    });
  }

  private async findTarget(
    tx: Tx,
    organizationId: string,
    where: Prisma.membersWhereInput,
  ): Promise<Target | null> {
    const member = await tx.members.findFirst({
      where: { ...where, organization_id: organizationId },
      select: {
        id: true,
        user_id: true,
        display_name: true,
        status: true,
        member_roles: {
          select: { role: true, store_id: true, group_id: true },
        },
      },
    });
    if (!member) return null;
    return {
      id: member.id,
      userId: member.user_id,
      name: member.display_name,
      status: member.status as Target['status'],
      roles: member.member_roles.map(toAssignment),
    };
  }

  private async assertOwnerRemains(
    tx: Tx,
    organizationId: string,
    memberId: string,
    rolesAfter: readonly RoleAssignment[],
  ): Promise<void> {
    // 解約した会社には、オーナーが残らなくてよい（退会を止めない）
    const isClosed = await tx.organizations.count({
      where: { id: organizationId, status: 'closed' },
    });
    if (isClosed > 0) return;
    const owners = await tx.members.findMany({
      where: {
        organization_id: organizationId,
        status: 'active',
        member_roles: { some: { role: 'owner' } },
      },
      select: { id: true },
    });
    const isOwner = owners.some((owner) => owner.id === memberId);
    const after = owners.map((owner) => ({
      status: 'active',
      roles:
        owner.id === memberId ? rolesAfter : ([{ role: 'owner' }] as const),
    }));
    if (isOwner && !hasActiveOwner(after)) throw conflict('LAST_OWNER');
  }

  private async end(
    tx: Tx,
    actor: Actor,
    target: Target,
    action: string,
    detail: Record<string, string>,
    self?: Target,
  ): Promise<void> {
    await this.assertOwnerRemains(tx, actor.organizationId, target.id, []);
    await tx.member_roles.deleteMany({ where: { member_id: target.id } });
    await tx.members.update({
      where: { id: target.id },
      data: { status: 'removed', ...touched() },
      select: { id: true },
    });
    await this.closeDoors(tx, actor, target, 'member_removed');
    await markStaffLeft(tx, Prisma.sql`f.member_id = ${target.id}::uuid`);
    await tx.alert_recipients.deleteMany({ where: { member_id: target.id } });
    await tx.owner_transfers.updateMany({
      where: {
        OR: [{ from_member_id: target.id }, { to_member_id: target.id }],
        status: { in: ['requested', 'accepted'] },
      },
      data: { status: 'cancelled' },
    });
    await this.audit.record(
      tx,
      {
        organizationId: actor.organizationId,
        action,
        targetType: 'member',
        targetId: target.id,
        detail,
      },
      self && {
        kind: 'member',
        userId: self.userId,
        memberId: self.id,
        name: self.name,
      },
    );
  }

  /** 停止と退職の両方で、次の 1 回目から入れなくする。通知も外の AI も、本人の代わりに動くものは全部止める */
  private async closeDoors(
    tx: Tx,
    actor: Actor,
    target: Target,
    reason: string,
  ): Promise<void> {
    const now = new Date();
    await revokeLogins(tx, target.userId, reason);
    await endStaffSessions(tx, { staff: { member_id: target.id } }, 'revoked');
    await tx.ai_connections.updateMany({
      where: { member_id: target.id, revoked_at: null },
      data: { revoked_at: now, revoked_by: actor.userId },
    });
    await tx.push_subscriptions.deleteMany({ where: { member_id: target.id } });
    await tx.alert_deliveries.updateMany({
      where: { member_id: target.id, status: 'queued' },
      data: { status: 'skipped' },
    });
    // この人が招いた、まだ受けていない招待も閉じる（外された人が、知り合いを残していけないように）
    await tx.invitations.updateMany({
      where: {
        organization_id: actor.organizationId,
        invited_by: target.userId,
        status: 'pending',
      },
      data: { status: 'revoked' },
    });
  }

  private record(
    tx: Tx,
    actor: Actor,
    action: string,
    targetId: string,
    detail?: Record<string, string | string[]>,
  ): Promise<void> {
    return this.audit.record(tx, {
      organizationId: actor.organizationId,
      action,
      targetType: 'member',
      targetId,
      detail,
    });
  }
}

const touched = () => ({
  updated_at: new Date(),
  lock_no: { increment: 1 },
});
const keyOf = (row: RoleAssignment) =>
  `${row.role}:${row.storeId ?? ''}:${row.groupId ?? ''}`;
const isSameRoles = (
  before: readonly RoleAssignment[],
  after: readonly RoleAssignment[],
) =>
  before.length === after.length &&
  after.every((row) => before.some((old) => keyOf(old) === keyOf(row)));

/** 店舗向けの表をまだ作っていない環境 */
const isMissingTable = (error: unknown) => {
  const state = readDbError(error)?.sqlState;
  return (
    state === '42P01' ||
    state === '3F000' ||
    (error as { code?: unknown } | null)?.code === 'P2021'
  );
};

async function revokeLogins(
  tx: Tx,
  userId: string,
  reason: string,
): Promise<void> {
  await tx.member_sessions.updateMany({
    where: { user_id: userId, revoked_at: null },
    data: { revoked_at: new Date(), revoked_reason: reason },
  });
}
