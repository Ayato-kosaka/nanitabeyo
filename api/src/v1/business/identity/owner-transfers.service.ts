import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  type OwnershipStatus,
  type OwnerTransfer,
  OWNER_TRANSFER_EXPIRE_DAYS,
  OWNER_TRANSFER_PAYOUT_LOCK_DAYS,
  OWNER_TRANSFER_WAIT_HOURS,
  type ownerTransferInput,
} from '@shared/contracts/company';
import type { z } from 'zod';
import {
  type ActorContext,
  AuditService,
  BusinessContextService,
  BusinessTransaction,
  conflict,
  notFound,
  type Tx,
} from '../../../core/business';
import type { Prisma } from '../../../../../shared/prisma/client';
import { MembersService } from './members.service';
import { lockPeople } from './people-access';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** 当社が本人を確認して進めるときは、いまのオーナーが気づいて止められるよう、長く待つ */
const RECOVERY_WAIT_DAYS = 7;
const OPEN = ['requested', 'accepted'];

const SELECT = {
  id: true,
  organization_id: true,
  status: true,
  keep_role: true,
  created_at: true,
  expires_at: true,
  effective_at: true,
  from_member_id: true,
  to_member_id: true,
  organizations: { select: { name: true } },
  members_owner_transfers_from_member_idTomembers: {
    select: { display_name: true },
  },
  members_owner_transfers_to_member_idTomembers: {
    select: { display_name: true, user_id: true },
  },
} satisfies Prisma.owner_transfersSelect;
type Row = Prisma.owner_transfersGetPayload<{ select: typeof SELECT }>;

/**
 * #2194 オーナーの移譲。申請 → 相手が承諾 → 72 時間後に成立。成立までは、どちらからでも取り消せる。
 *
 * 【設計】オーナーは招待でも役割の変更でも渡せない。乗っ取った人が 1 回の操作で会社を持っていけないよう、
 * 相手の承諾と、全オーナーへの通知と、待つ時間の 3 つを必ず通す。
 */
@Injectable()
export class OwnerTransfersService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly context: BusinessContextService,
    private readonly audit: AuditService,
    private readonly members: MembersService,
  ) {}

  async ofOrganization(organizationId: string): Promise<OwnershipStatus> {
    const { db } = this.transaction;
    const [owners, row, last] = await Promise.all([
      db.$queryRaw<{ id: string; name: string; seen_at: Date | null }[]>`
        SELECT m.id, m.display_name AS name,
          (SELECT max(ms.last_seen_at) FROM business.member_sessions ms WHERE ms.user_id = m.user_id) AS seen_at
        FROM business.members m
        WHERE m.organization_id = ${organizationId}::uuid AND m.status = 'active'
          AND EXISTS (SELECT 1 FROM business.member_roles mr WHERE mr.member_id = m.id AND mr.role = 'owner')
        ORDER BY m.created_at`,
      db.owner_transfers.findFirst({
        where: { organization_id: organizationId, ...stillOpen() },
        select: SELECT,
      }),
      db.owner_transfers.findFirst({
        where: { organization_id: organizationId, status: 'completed' },
        orderBy: { completed_at: 'desc' },
        select: { completed_at: true },
      }),
    ]);
    const lockedUntil =
      (last?.completed_at?.getTime() ?? 0) +
      OWNER_TRANSFER_PAYOUT_LOCK_DAYS * DAY;
    return {
      owners: owners.map((owner) => ({
        memberId: owner.id,
        name: owner.name,
        lastActiveAt: owner.seen_at?.toISOString() ?? null,
      })),
      transfer: row && (await this.toTransfer(row)),
      payoutLockedUntil:
        lockedUntil > Date.now() ? new Date(lockedUntil).toISOString() : null,
    };
  }

  /** 自分が受け取る側になっている移譲 */
  async ofUser(userId: string): Promise<OwnerTransfer[]> {
    const rows = await this.transaction.db.owner_transfers.findMany({
      where: {
        ...stillOpen(),
        organizations: { status: 'active' },
        members_owner_transfers_to_member_idTomembers: {
          user_id: userId,
          status: 'active',
        },
      },
      orderBy: { created_at: 'asc' },
      select: SELECT,
    });
    return Promise.all(rows.map((row) => this.toTransfer(row)));
  }

  async request(
    organizationId: string,
    userId: string,
    { toMemberId, keepRole }: z.output<typeof ownerTransferInput>,
  ): Promise<{ id: string }> {
    return this.transaction.run(async (tx) => {
      await lockPeople(tx, organizationId);
      const from = await tx.members.findFirst({
        where: { organization_id: organizationId, user_id: userId, ...isOwner },
        select: { id: true },
      });
      if (!from) throw notFound('MEMBER_NOT_FOUND');
      return this.open(tx, {
        organizationId,
        fromMemberId: from.id,
        toMemberId,
        keepRole,
      });
    });
  }

  private async open(
    tx: Tx,
    input: {
      organizationId: string;
      fromMemberId: string;
      toMemberId: string;
      keepRole: 'owner' | 'admin' | null;
    },
    detail: Record<string, string> = {},
  ): Promise<{ id: string }> {
    const { organizationId, fromMemberId, toMemberId, keepRole } = input;
    const target = await tx.members.findFirst({
      where: {
        id: toMemberId,
        organization_id: organizationId,
        status: 'active',
        NOT: { member_roles: { some: { role: 'owner' } } },
      },
      select: { id: true },
    });
    if (!target) throw conflict('OWNER_TRANSFER_TARGET');
    await tx.owner_transfers.updateMany({
      where: {
        organization_id: organizationId,
        status: 'requested',
        expires_at: { lte: new Date() },
      },
      data: { status: 'expired' },
    });
    const id = randomUUID();
    const { count } = await tx.owner_transfers.createMany({
      data: {
        id,
        organization_id: organizationId,
        from_member_id: fromMemberId,
        to_member_id: toMemberId,
        keep_role: keepRole,
        expires_at: new Date(Date.now() + OWNER_TRANSFER_EXPIRE_DAYS * DAY),
      },
      skipDuplicates: true,
    });
    if (count === 0) throw conflict('OWNER_TRANSFER_PENDING');
    await this.audit.record(tx, {
      organizationId,
      action: 'owner_transfer.requested',
      targetType: 'owner_transfer',
      targetId: id,
      detail: {
        fromMemberId,
        toMemberId,
        keepRole: keepRole ?? 'none',
        ...detail,
      },
    });
    return { id };
  }

  /** 受ける人の返事。承諾は、二段階を通した直後だけ（呼ぶ側で確かめる） */
  async answer(userId: string, id: string, accept: boolean): Promise<void> {
    await this.change(id, async (tx, row) => {
      const to = row.members_owner_transfers_to_member_idTomembers;
      if (to.user_id !== userId) throw notFound('OWNER_TRANSFER_NOT_FOUND');
      const actor: ActorContext = {
        kind: 'member',
        userId,
        memberId: row.to_member_id,
        name: to.display_name,
      };
      if (!accept) return this.cancelRow(tx, row, actor);
      // 当社が代わりに申請したものは、別の運営の確認でしか進まない
      if (await this.findOperator(tx, id)) {
        throw conflict('OTHER_OPERATOR_REQUIRED');
      }
      if (row.status === 'accepted') return;
      await this.accept(tx, row, OWNER_TRANSFER_WAIT_HOURS * HOUR, actor);
    });
  }

  /** 渡す側（どのオーナーでも）と当社からの取り消し。成立する前ならいつでもできる */
  async cancel(organizationId: string, id: string): Promise<void> {
    await this.change(id, (tx, row) => {
      if (row.organization_id !== organizationId) {
        throw notFound('OWNER_TRANSFER_NOT_FOUND');
      }
      return this.cancelRow(tx, row);
    });
  }

  // ---- オーナーが利用できなくなったとき（当社の手続き） ----

  /**
   * 書類と電話で確かめたうえで、運営が代わりに申請する。成立には、別の運営の確認と 7 日が要る。
   * その間はオーナー全員に通知が届き、オーナー本人が取り消せる。
   */
  async requestRecovery(
    organizationId: string,
    toMemberId: string,
    basis: string,
  ): Promise<{ id: string }> {
    return this.transaction.run(async (tx) => {
      await lockPeople(tx, organizationId);
      const from = await tx.members.findFirst({
        where: { organization_id: organizationId, ...isOwner },
        orderBy: { created_at: 'asc' },
        select: { id: true },
      });
      if (!from) throw notFound('ORGANIZATION_NOT_FOUND');
      return this.open(
        tx,
        {
          organizationId,
          fromMemberId: from.id,
          toMemberId,
          keepRole: 'admin',
        },
        { basis },
      );
    });
  }

  async approveRecovery(operatorId: string, id: string): Promise<void> {
    await this.change(id, async (tx, row) => {
      const requestedBy = await this.findOperator(tx, id);
      if (!requestedBy) throw notFound('OWNER_TRANSFER_NOT_FOUND');
      if (requestedBy === operatorId) throw conflict('OTHER_OPERATOR_REQUIRED');
      if (row.status === 'accepted') return;
      await this.accept(tx, row, RECOVERY_WAIT_DAYS * DAY);
    });
  }

  /** 運営が申請したものなら、その人 */
  async findOperator(tx: Tx, id: string): Promise<string | null> {
    const log = await tx.audit_logs.findFirst({
      where: {
        target_type: 'owner_transfer',
        target_id: id,
        action: 'owner_transfer.requested',
        actor_kind: 'operator',
      },
      select: { actor_id: true },
    });
    return log?.actor_id ?? null;
  }

  // ---- 定期処理 ----

  /** 待つ時間が過ぎたものを成立させ、返事の無いものを無効にする。何度呼んでもよい */
  async settleDue(now = new Date()): Promise<{ completed: number }> {
    const { db } = this.transaction;
    await db.owner_transfers.updateMany({
      where: { status: 'requested', expires_at: { lte: now } },
      data: { status: 'expired' },
    });
    const due = await db.owner_transfers.findMany({
      where: { status: 'accepted', effective_at: { lte: now } },
      select: { id: true },
      take: 100,
    });
    let completed = 0;
    for (const { id } of due) {
      const isCompleted = await this.context.runAs(
        { kind: 'system', job: 'owner_transfer' },
        () => this.change(id, (tx, row) => this.complete(tx, row, now)),
      );
      if (isCompleted) completed++;
    }
    return { completed };
  }

  private async complete(tx: Tx, row: Row, now: Date): Promise<boolean> {
    if (row.status !== 'accepted' || !row.effective_at) return false;
    if (row.effective_at > now) return false;
    const {
      organization_id: organizationId,
      from_member_id: fromId,
      to_member_id: toId,
    } = row;
    const [from, to] = await Promise.all([
      tx.members.count({ where: { id: fromId, ...isOwner } }),
      tx.members.count({ where: { id: toId, status: 'active' } }),
    ]);
    // 待っている間に、どちらかが会社から外れた・オーナーでなくなった
    if (from === 0 || to === 0) {
      await this.cancelRow(tx, row);
      return false;
    }
    await tx.owner_transfers.update({
      where: { id: row.id },
      data: { status: 'completed', completed_at: now },
      select: { id: true },
    });
    // 付けてから外す。オーナーが 1 人もいない瞬間を作らない
    await this.members.replaceRoles(tx, toId, 'owner');
    if (row.keep_role === 'admin') {
      await this.members.replaceRoles(tx, fromId, 'admin');
    }
    if (row.keep_role === null) {
      await this.members.endAfterTransfer(tx, organizationId, fromId);
    }
    await this.audit.record(tx, {
      organizationId,
      action: 'owner_transfer.completed',
      targetType: 'owner_transfer',
      targetId: row.id,
      detail: { fromMemberId: fromId, toMemberId: toId },
    });
    return true;
  }

  // ---- 内側 ----

  /** 会社ごとに 1 つずつ。「承諾」と「取り消し」が同時に届いても、先の 1 つだけが効く */
  private change<T>(
    id: string,
    work: (tx: Tx, row: Row) => Promise<T>,
  ): Promise<T> {
    return this.transaction.run(async (tx) => {
      const found = await tx.owner_transfers.findUnique({
        where: { id },
        select: { organization_id: true },
      });
      if (!found) throw notFound('OWNER_TRANSFER_NOT_FOUND');
      await lockPeople(tx, found.organization_id);
      const row = await tx.owner_transfers.findFirst({
        where: { id, status: { in: OPEN } },
        select: SELECT,
      });
      const isExpired =
        row?.status === 'requested' && row.expires_at.getTime() <= Date.now();
      if (!row || isExpired) throw notFound('OWNER_TRANSFER_NOT_FOUND');
      return work(tx, row);
    });
  }

  private async accept(
    tx: Tx,
    row: Row,
    waitMs: number,
    actor?: ActorContext,
  ): Promise<void> {
    const now = Date.now();
    const effectiveAt = new Date(now + waitMs);
    await tx.owner_transfers.update({
      where: { id: row.id },
      data: {
        status: 'accepted',
        accepted_at: new Date(now),
        effective_at: effectiveAt,
      },
      select: { id: true },
    });
    await this.audit.record(
      tx,
      {
        organizationId: row.organization_id,
        action: 'owner_transfer.accepted',
        targetType: 'owner_transfer',
        targetId: row.id,
        detail: {
          fromMemberId: row.from_member_id,
          toMemberId: row.to_member_id,
          effectiveAt: effectiveAt.toISOString(),
        },
      },
      actor,
    );
  }

  private async cancelRow(
    tx: Tx,
    row: Row,
    actor?: ActorContext,
  ): Promise<void> {
    await tx.owner_transfers.update({
      where: { id: row.id },
      data: { status: 'cancelled' },
      select: { id: true },
    });
    await this.audit.record(
      tx,
      {
        organizationId: row.organization_id,
        action: 'owner_transfer.cancelled',
        targetType: 'owner_transfer',
        targetId: row.id,
        detail: {
          fromMemberId: row.from_member_id,
          toMemberId: row.to_member_id,
        },
      },
      actor,
    );
  }

  private async toTransfer(row: Row): Promise<OwnerTransfer> {
    return {
      id: row.id,
      organizationId: row.organization_id,
      organizationName: row.organizations.name,
      status: row.status as OwnerTransfer['status'],
      from: {
        memberId: row.from_member_id,
        name: row.members_owner_transfers_from_member_idTomembers.display_name,
      },
      to: {
        memberId: row.to_member_id,
        name: row.members_owner_transfers_to_member_idTomembers.display_name,
      },
      keepRole: row.keep_role as OwnerTransfer['keepRole'],
      requestedAt: row.created_at.toISOString(),
      expiresAt: row.expires_at.toISOString(),
      effectiveAt: row.effective_at?.toISOString() ?? null,
      isByOperator:
        (await this.findOperator(this.transaction.db, row.id)) !== null,
    };
  }
}

const isOwner = {
  status: 'active',
  member_roles: { some: { role: 'owner' } },
};
const stillOpen = () => ({
  OR: [
    { status: 'accepted' },
    { status: 'requested', expires_at: { gt: new Date() } },
  ],
});
