import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  type createInvitationInput,
  type InvitationAccepted,
  type InvitationPreview,
  type InvitationSent,
  type InvitationSummary,
  maskEmail,
  type RoleAssignment,
} from '@shared/contracts/identity';
import type { z } from 'zod';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  forbidden,
  notFound,
  tooManyRequests,
  type Tx,
} from '../../../core/business';
import { hashSecret, newSecret } from '../../../core/business/secrets';
import { InvitationMailer } from './invitation-mailer';
import {
  lockPeople,
  PeopleAccess,
  toAssignment,
  toRoleRow,
} from './people-access';

const TOKEN_PREFIX = 'nbi_';
const VALID_DAYS = 7;
const MAX_SENDS_PER_DAY = 5;
const DAY_MS = 86_400_000;
const RETRY_MS = 10 * 60_000;

const ROLES = {
  select: { role: true, store_id: true, group_id: true },
} as const;

type Actor = { organizationId: string; userId: string };
type User = { userId: string; email: string | null };

/**
 * #2194 メンバーを招待する。合言葉は 1 回しか出さず、DB にはハッシュだけを置く。
 *
 * 【設計】
 * - リンクを開いただけでは受けない。会社のメールの検査が、届く前にリンクを開くことがある。
 * - 宛先と違うログインでも受けられる（店のメールに送り、自分のメールで入る人が多い）。違うことは履歴に残す。
 */
@Injectable()
export class InvitationsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
    private readonly mailer: InvitationMailer,
  ) {}

  /** storeId を渡すと、その店だけの招待に絞る（店長が見る） */
  async list(actor: Actor, storeId?: string): Promise<InvitationSummary[]> {
    const { db } = this.transaction;
    const [rows, access] = await Promise.all([
      db.invitations.findMany({
        where: {
          organization_id: actor.organizationId,
          status: { in: ['pending', 'expired'] },
          // 切れてから 30 日たったものは出さない
          expires_at: { gt: new Date(Date.now() - 30 * DAY_MS) },
          ...(storeId
            ? { invitation_roles: { some: { store_id: storeId } } }
            : {}),
        },
        orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
        take: 200,
        include: { invitation_roles: ROLES },
      }),
      PeopleAccess.load(db, actor.organizationId, actor.userId),
    ]);
    const inviters = await db.members.findMany({
      where: {
        organization_id: actor.organizationId,
        user_id: { in: rows.map((row) => row.invited_by) },
      },
      select: { user_id: true, display_name: true },
    });
    const nameOf = new Map(
      inviters.map((row) => [row.user_id, row.display_name]),
    );
    return rows.map((row) => {
      const roles = row.invitation_roles.map(toAssignment);
      return {
        id: row.id,
        name: row.display_name,
        email: row.email,
        roles,
        status:
          row.status === 'expired' || row.expires_at <= new Date()
            ? 'expired'
            : 'pending',
        expiresAt: row.expires_at.toISOString(),
        sentCount: row.sent_count,
        lastSentAt: row.last_sent_at.toISOString(),
        invitedByName: nameOf.get(row.invited_by) ?? null,
        canEdit: access.canGive(roles),
      };
    });
  }

  async create(
    actor: Actor,
    input: z.output<typeof createInvitationInput>,
  ): Promise<InvitationSent> {
    const { organizationId } = actor;
    const id = input.id ?? randomUUID();
    const issued = await this.transaction.run(async (tx) => {
      await lockPeople(tx, organizationId);
      const access = await PeopleAccess.load(tx, organizationId, actor.userId);
      access.assertCanGive(input.roles);
      const mine = await tx.invitations.findFirst({
        where: { id },
        select: {
          organization_id: true,
          invited_by: true,
          status: true,
          created_at: true,
        },
      });
      if (mine) {
        // 返事が届かずに送り直した。前の合言葉は返せない（控えていない）ので、作り直して返す。
        // 時間を区切らないと、ここから 1 日 5 通の上限を越えて送れる
        const isRetry =
          mine.organization_id === organizationId &&
          mine.invited_by === actor.userId &&
          mine.status === 'pending' &&
          mine.created_at.getTime() > Date.now() - RETRY_MS;
        if (!isRetry) throw conflict('ALREADY_EXISTS');
        return this.reissue(tx, id, { isCounted: false });
      }
      const member = await tx.members.findFirst({
        where: {
          organization_id: organizationId,
          email: input.email,
          status: { not: 'removed' },
        },
        select: { id: true, status: true },
      });
      if (member) {
        throw conflict(
          member.status === 'suspended'
            ? 'MEMBER_SUSPENDED'
            : 'MEMBER_ALREADY_EXISTS',
          undefined,
          { memberId: member.id },
        );
      }
      await tx.invitations.updateMany({
        where: {
          organization_id: organizationId,
          email: input.email,
          status: 'pending',
          expires_at: { lte: new Date() },
        },
        data: { status: 'expired' },
      });
      const waiting = await tx.invitations.findFirst({
        where: {
          organization_id: organizationId,
          email: input.email,
          status: 'pending',
        },
        select: { id: true },
      });
      if (waiting) {
        throw conflict('INVITATION_ALREADY_SENT', undefined, {
          invitationId: waiting.id,
        });
      }
      const token = newSecret(TOKEN_PREFIX);
      const expiresAt = new Date(Date.now() + VALID_DAYS * DAY_MS);
      await tx.invitations.create({
        data: {
          id,
          organization_id: organizationId,
          email: input.email,
          display_name: input.name,
          token_hash: hashSecret(token),
          expires_at: expiresAt,
          invited_by: actor.userId,
          invitation_roles: { create: input.roles.map(toRoleRow) },
        },
        select: { id: true },
      });
      await this.record(
        tx,
        organizationId,
        'invitation.created',
        id,
        input.roles,
      );
      return { token, expiresAt };
    });
    return this.send(organizationId, id, issued);
  }

  /** 同じ招待を送り直す。前のリンクは、ここで使えなくなる */
  async resend(
    actor: Actor,
    invitationId: string,
    storeId?: string,
  ): Promise<InvitationSent> {
    const issued = await this.transaction.run(async (tx) => {
      await lockPeople(tx, actor.organizationId);
      const { roles } = await this.findMine(tx, actor, invitationId, storeId);
      const result = await this.reissue(tx, invitationId, { isCounted: true });
      await this.record(
        tx,
        actor.organizationId,
        'invitation.resent',
        invitationId,
        roles,
      );
      return result;
    });
    return this.send(actor.organizationId, invitationId, issued);
  }

  async revoke(
    actor: Actor,
    invitationId: string,
    storeId?: string,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      await lockPeople(tx, actor.organizationId);
      const { roles } = await this.findMine(tx, actor, invitationId, storeId);
      await tx.invitations.update({
        where: { id: invitationId },
        data: { status: 'revoked' },
        select: { id: true },
      });
      await this.record(
        tx,
        actor.organizationId,
        'invitation.revoked',
        invitationId,
        roles,
      );
    });
  }

  // ---- 招かれた人 ----

  async preview(token: string): Promise<InvitationPreview> {
    const { db } = this.transaction;
    const invitation = await db.invitations.findUnique({
      where: { token_hash: hashSecret(token) },
      include: {
        organizations: { select: { name: true, status: true } },
        invitation_roles: ROLES,
      },
    });
    assertUsable(invitation);
    const [inviter, names] = await Promise.all([
      db.members.findFirst({
        where: {
          organization_id: invitation.organization_id,
          user_id: invitation.invited_by,
        },
        select: { display_name: true },
      }),
      scopeNames(db, invitation.organization_id),
    ]);
    return {
      organizationName: invitation.organizations.name,
      inviterName: inviter?.display_name ?? null,
      emailHint: maskEmail(invitation.email),
      roles: invitation.invitation_roles.map(toAssignment).map((row) => ({
        role: row.role,
        scopeName: names.get(row.storeId ?? row.groupId ?? '') ?? null,
      })),
      expiresAt: invitation.expires_at.toISOString(),
    };
  }

  async accept(user: User, token: string): Promise<InvitationAccepted> {
    const tokenHash = hashSecret(token);
    return this.transaction.run(async (tx) => {
      const found = await tx.invitations.findUnique({
        where: { token_hash: tokenHash },
        select: { organization_id: true },
      });
      if (!found) throw notFound('INVITATION_NOT_FOUND');
      const organizationId = found.organization_id;
      await lockPeople(tx, organizationId);
      // 鍵を取ってから読み直す。待っている間に、取り消し・受諾が済んでいることがある
      const invitation = await tx.invitations.findUnique({
        where: { token_hash: tokenHash },
        include: {
          organizations: { select: { status: true } },
          invitation_roles: ROLES,
        },
      });
      const roles = invitation?.invitation_roles.map(toAssignment) ?? [];
      const result = {
        organizationId,
        storeId: roles.find((row) => row.storeId !== null)?.storeId ?? null,
      };
      const member = await tx.members.findUnique({
        where: {
          organization_id_user_id: {
            organization_id: organizationId,
            user_id: user.userId,
          },
        },
        select: { id: true, status: true, display_name: true },
      });
      if (member?.status === 'suspended') throw conflict('MEMBER_SUSPENDED');
      // 応答が届かずに、もう一度送られた。外れた人には、受けたときの答えを返さない
      if (
        invitation?.accepted_by === user.userId &&
        member?.status === 'active'
      ) {
        return result;
      }
      assertUsable(invitation);
      const name =
        member?.status === 'active'
          ? member.display_name
          : invitation.display_name;
      const memberId = member?.id ?? randomUUID();
      if (!member) {
        await tx.members.create({
          data: {
            id: memberId,
            organization_id: organizationId,
            user_id: user.userId,
            display_name: name,
            email: user.email,
          },
          select: { id: true },
        });
      } else if (member.status === 'removed') {
        await tx.members.update({
          where: { id: memberId },
          data: {
            status: 'active',
            display_name: name,
            email: user.email,
            updated_at: new Date(),
            lock_no: { increment: 1 },
          },
          select: { id: true },
        });
      }
      // すでに入っている人は、新しい範囲だけ足す。いまの役割を招待で上書きしない
      await tx.member_roles.createMany({
        data: roles.map((row) => ({ member_id: memberId, ...toRoleRow(row) })),
        skipDuplicates: true,
      });
      await tx.invitations.update({
        where: { id: invitation.id },
        data: {
          status: 'accepted',
          accepted_by: user.userId,
          accepted_at: new Date(),
        },
        select: { id: true },
      });
      await this.audit.record(
        tx,
        {
          organizationId,
          storeId: result.storeId,
          action: 'invitation.accepted',
          targetType: 'invitation',
          targetId: invitation.id,
          detail: {
            roles: roles.map((row) => row.role),
            isOtherEmail:
              user.email?.toLowerCase() !== invitation.email.toLowerCase(),
          },
        },
        { kind: 'member', userId: user.userId, memberId, name },
      );
      return result;
    });
  }

  // ---- 内側 ----

  /** 自分が作れる範囲の招待だけを、送り直し・取り消しできる */
  private async findMine(
    tx: Tx,
    actor: Actor,
    invitationId: string,
    storeId: string | undefined,
  ): Promise<{ roles: RoleAssignment[] }> {
    const invitation = await tx.invitations.findFirst({
      where: {
        id: invitationId,
        organization_id: actor.organizationId,
        status: { in: ['pending', 'expired'] },
      },
      include: { invitation_roles: ROLES },
    });
    const roles = invitation?.invitation_roles.map(toAssignment) ?? [];
    if (
      !invitation ||
      (storeId !== undefined && !roles.some((row) => row.storeId === storeId))
    ) {
      throw notFound('INVITATION_NOT_FOUND');
    }
    const access = await PeopleAccess.load(
      tx,
      actor.organizationId,
      actor.userId,
    );
    if (!access.canGive(roles)) throw forbidden('ROLE_NOT_ASSIGNABLE');
    return { roles };
  }

  private async reissue(
    tx: Tx,
    id: string,
    { isCounted }: { isCounted: boolean },
  ): Promise<{ token: string; expiresAt: Date }> {
    const token = newSecret(TOKEN_PREFIX);
    const expiresAt = new Date(Date.now() + VALID_DAYS * DAY_MS);
    // 数は「最後に送ってから 1 日」で数え直す
    const [row] = await tx.$queryRaw<{ id: string }[]>`
      UPDATE business.invitations i SET
        token_hash = ${hashSecret(token)}, expires_at = ${expiresAt}, status = 'pending',
        sent_count = CASE WHEN NOT ${isCounted} THEN i.sent_count
          WHEN i.last_sent_at < now() - interval '1 day' THEN 1 ELSE i.sent_count + 1 END,
        last_sent_at = now()
      WHERE i.id = ${id}::uuid
        AND (NOT ${isCounted} OR i.sent_count < ${MAX_SENDS_PER_DAY} OR i.last_sent_at < now() - interval '1 day')
      RETURNING i.id`;
    if (!row) throw tooManyRequests('INVITATION_SEND_LIMIT');
    return { token, expiresAt };
  }

  /** 書き込みが確定してから送る。送れなくても招待は残り、送り直せる */
  private async send(
    organizationId: string,
    id: string,
    { token, expiresAt }: { token: string; expiresAt: Date },
  ): Promise<InvitationSent> {
    const { db } = this.transaction;
    const invitation = await db.invitations.findUniqueOrThrow({
      where: { id },
      select: {
        email: true,
        invited_by: true,
        organizations: { select: { name: true } },
      },
    });
    const inviter = await db.members.findFirst({
      where: {
        organization_id: organizationId,
        user_id: invitation.invited_by,
      },
      select: { display_name: true },
    });
    const delivery = await this.mailer.send({
      organizationId,
      to: invitation.email,
      organizationName: invitation.organizations.name,
      inviterName: inviter?.display_name ?? null,
      path: `/invite/${token}`,
      expiresAt,
    });
    return { id, token, expiresAt: expiresAt.toISOString(), delivery };
  }

  private record(
    tx: Tx,
    organizationId: string,
    action: string,
    targetId: string,
    roles: readonly RoleAssignment[],
  ): Promise<void> {
    const [first] = roles;
    return this.audit.record(tx, {
      organizationId,
      // 1 店だけの招待は、その店の履歴にも出す
      storeId: roles.length === 1 ? first.storeId : null,
      action,
      targetType: 'invitation',
      targetId,
      detail: { roles: roles.map((row) => row.role) },
    });
  }
}

type Usable = {
  status: string;
  expires_at: Date;
  organizations: { status: string };
  invitation_roles: readonly unknown[];
};
/** 使えない理由は分けて返す。「期限切れ」と「取り消し」では、頼む相手への言い方が変わる */
function assertUsable<T extends Usable>(
  invitation: T | null,
): asserts invitation is T {
  if (!invitation) throw notFound('INVITATION_NOT_FOUND');
  if (invitation.status === 'accepted') throw conflict('INVITATION_USED');
  // 招かれた先の店・店舗グループが消えていれば、受けても何も開けない
  if (
    invitation.status === 'revoked' ||
    invitation.organizations.status !== 'active' ||
    invitation.invitation_roles.length === 0
  ) {
    throw conflict('INVITATION_REVOKED');
  }
  if (invitation.status === 'expired' || invitation.expires_at <= new Date()) {
    throw conflict('INVITATION_EXPIRED');
  }
}

/** 店と店舗グループの名前。店名は、社内の呼び名が無ければ店舗マスターから読む */
export async function scopeNames(
  db: Pick<Tx, '$queryRaw'>,
  organizationId: string,
): Promise<Map<string, string>> {
  const rows = await db.$queryRaw<{ id: string; name: string }[]>`
    SELECT s.id, COALESCE(s.display_name, r.name) AS name
    FROM business.stores s LEFT JOIN restaurants r ON r.id = s.restaurant_id
    WHERE s.organization_id = ${organizationId}::uuid
    UNION ALL
    SELECT g.id, g.name FROM business.store_groups g WHERE g.organization_id = ${organizationId}::uuid`;
  return new Map(rows.map((row) => [row.id, row.name]));
}
