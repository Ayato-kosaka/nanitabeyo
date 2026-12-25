import { Injectable } from '@nestjs/common';
import type { AiConnection } from '@shared/contracts/aiAccess';
import { type AiScope, isAiScope } from '@shared/domain/aiAccess';
import type { Prisma } from '../../../../shared/prisma/client';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  notFound,
  type StoreContext,
  type Tx,
} from '../../core/business';
import { toAiClient } from '../oauth/oauth-clients.service';

const MINUTE = 60_000;
/** 同意してから、AI サービスが鍵を受け取りに来るまでの猶予 */
const PENDING_TTL = 10 * MINUTE;
/** 使い続けていても、1 年に 1 回は同意し直す */
const CONNECTION_TTL = 365 * 24 * 60 * MINUTE;

type Active = { id: string; scopes: string[]; expiresAt: Date };
type Member = Extract<ActorContext, { kind: 'member' }>;

const alive = () =>
  ({
    revoked_at: null,
    expires_at: { gt: new Date() },
    members: { status: 'active' },
    oauth_clients: { blocked_at: null },
  }) satisfies Prisma.ai_connectionsWhereInput;

/** #2281 店舗の担当者が許可した AI サービスとの接続。許可・一覧・解除を、すべてここで行い履歴に残す */
@Injectable()
export class AiConnections {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  async create(
    tx: Tx,
    input: {
      member: Member;
      organizationId: string;
      client: { id: string; name: string };
      storeIds: readonly string[];
      scopes: readonly AiScope[];
    },
  ): Promise<string> {
    const { member, organizationId, client, storeIds, scopes } = input;
    const { id } = await tx.ai_connections.create({
      data: {
        organization_id: organizationId,
        member_id: member.memberId,
        oauth_client_id: client.id,
        scopes: [...scopes],
        expires_at: new Date(Date.now() + PENDING_TTL),
        ai_connection_stores: {
          create: storeIds.map((storeId) => ({ store_id: storeId })),
        },
      },
      select: { id: true },
    });
    await this.audit.record(
      tx,
      {
        organizationId,
        storeId: storeIds[0],
        action: 'ai_connection.created',
        targetType: 'ai_connection',
        targetId: id,
        detail: {
          service: client.name,
          scopes: [...scopes],
          storeIds: [...storeIds],
        },
      },
      member,
    );
    return id;
  }

  /** AI サービスが鍵を受け取った。ここから 1 年間有効 */
  async activate(tx: Tx, id: string): Promise<Active | null> {
    const { count } = await tx.ai_connections.updateMany({
      where: { id, ...alive() },
      data: { expires_at: new Date(Date.now() + CONNECTION_TTL) },
    });
    return count === 1 ? this.findActive(tx, id) : null;
  }

  async findActive(tx: Tx, id: string): Promise<Active | null> {
    const row = await tx.ai_connections.findFirst({
      where: { id, ...alive() },
      select: { id: true, scopes: true, expires_at: true },
    });
    return row && { id, scopes: row.scopes, expiresAt: row.expires_at };
  }

  /** 人の操作によらない解除（鍵の再使用の検知・AI サービス側での解除） */
  async end(
    tx: Tx,
    id: string,
    reason: 'token_reused' | 'requested_by_service',
  ): Promise<void> {
    await this.revoke(tx, id, { kind: 'system', job: 'ai_connection' }, reason);
  }

  /** この店舗を操作できる接続。ほかの担当者の接続は、管理する権限を持つ人にだけ返す */
  async list(store: StoreContext, actor: Member): Promise<AiConnection[]> {
    const rows = await this.transaction.db.ai_connections.findMany({
      where: this.visibleTo(store, actor),
      orderBy: [{ created_at: 'desc' }, { id: 'asc' }],
      take: 200,
      select: {
        id: true,
        member_id: true,
        scopes: true,
        created_at: true,
        last_used_at: true,
        expires_at: true,
        members: { select: { display_name: true } },
        oauth_clients: {
          select: {
            client_id: true,
            registration: true,
            display_name: true,
            is_verified: true,
          },
        },
        _count: { select: { ai_connection_stores: true } },
      },
    });
    return rows.map((row) => ({
      id: row.id,
      client: toAiClient(row.oauth_clients),
      memberName: row.members.display_name,
      isMine: row.member_id === actor.memberId,
      scopes: row.scopes.filter(isAiScope),
      otherStoreCount: row._count.ai_connection_stores - 1,
      createdMs: row.created_at.getTime(),
      lastUsedMs: row.last_used_at?.getTime() ?? null,
      expiresMs: row.expires_at.getTime(),
    }));
  }

  async disconnect(
    store: StoreContext,
    actor: Member,
    id: string,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const found = await tx.ai_connections.findFirst({
        where: { id, ...this.visibleTo(store, actor) },
        select: { id: true },
      });
      if (!found) throw notFound('AI_CONNECTION_NOT_FOUND');
      await this.revoke(tx, id, actor, null);
    });
  }

  private visibleTo(store: StoreContext, actor: Member) {
    return {
      ...alive(),
      organization_id: store.organizationId,
      ai_connection_stores: { some: { store_id: store.storeId } },
      ...(store.permissions.has('ai_connection:manage')
        ? {}
        : { member_id: actor.memberId }),
    } satisfies Prisma.ai_connectionsWhereInput;
  }

  private async revoke(
    tx: Tx,
    id: string,
    actor: ActorContext,
    reason: string | null,
  ): Promise<void> {
    const { count } = await tx.ai_connections.updateMany({
      where: { id, revoked_at: null },
      data: {
        revoked_at: new Date(),
        revoked_by: 'userId' in actor ? actor.userId : null,
      },
    });
    if (count === 0) return;
    const row = await tx.ai_connections.findUniqueOrThrow({
      where: { id },
      select: {
        organization_id: true,
        oauth_clients: { select: { display_name: true } },
        ai_connection_stores: { take: 1, select: { store_id: true } },
      },
    });
    await this.audit.record(
      tx,
      {
        organizationId: row.organization_id,
        storeId: row.ai_connection_stores[0]?.store_id,
        action: 'ai_connection.revoked',
        targetType: 'ai_connection',
        targetId: id,
        detail: {
          service: row.oauth_clients.display_name,
          ...(reason ? { reason } : {}),
        },
      },
      actor,
    );
  }
}
