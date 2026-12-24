import { Injectable } from '@nestjs/common';
import type { Page } from '@shared/contracts/common';
import type {
  createSupportThreadInput,
  SupportMessage,
  SupportThread,
  SupportThreadDetail,
  supportListInput,
} from '@shared/contracts/alerts';
import type { z } from 'zod';
import type { Prisma } from '../../../../../shared/prisma/client';
import {
  AuditService,
  BusinessTransaction,
  notFound,
  publishAlert,
  type Tx,
} from '../../../core/business';
import { newHumanCode } from '../../../core/business/secrets';
import { STORE_NAME, storeNameOf } from '../stores/store-name';

/** 店舗に見せる、当社の側の名前。担当者の名前は出さない */
const OPERATOR_NAME = 'なに食べよ サポート';
const THREAD = {
  organizations: { select: { name: true } },
  stores: { select: STORE_NAME },
} satisfies Prisma.support_threadsInclude;
type Row = Prisma.support_threadsGetPayload<{ include: typeof THREAD }>;

/**
 * #2194 店舗から当社への問い合わせ。
 *
 * 【設計】会社の API（organizationId の権限）に載せず、ログインした本人の API にする。
 * 困っているのは、たいてい「入れない・止められている」人なので、会社が止まっていても書けるようにする。
 * 見えるのは自分が書いたものと、会社のオーナー・本部の担当者なら会社の全部。
 */
@Injectable()
export class SupportService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  async listMine(userId: string): Promise<SupportThread[]> {
    const { db } = this.transaction;
    const rows = await db.support_threads.findMany({
      where: visibleTo(userId),
      orderBy: { last_message_at: 'desc' },
      take: 100,
      include: THREAD,
    });
    return this.withNames(db, rows);
  }

  async detailMine(userId: string, id: string): Promise<SupportThreadDetail> {
    const row = await this.transaction.db.support_threads.findFirst({
      where: { id, ...visibleTo(userId) },
      include: THREAD,
    });
    if (!row) throw notFound('SUPPORT_THREAD_NOT_FOUND');
    return { ...(await this.detail(row)), screen: null, appVersion: null };
  }

  /** 同じ id の 2 回目（電波が切れて送り直した）は、先のものを返す */
  async create(
    userId: string,
    input: Omit<z.output<typeof createSupportThreadInput>, 'id'> & {
      id: string;
    },
  ): Promise<SupportThreadDetail> {
    await this.transaction.run(async (tx) => {
      const member = await tx.members.findFirst({
        where: {
          user_id: userId,
          organization_id: input.organizationId,
          status: 'active',
        },
        select: { display_name: true },
      });
      if (!member) throw notFound('ORGANIZATION_NOT_FOUND');
      if (input.storeId) {
        const count = await tx.stores.count({
          where: { id: input.storeId, organization_id: input.organizationId },
        });
        if (count === 0) throw notFound('STORE_NOT_FOUND');
      }
      const { count } = await tx.support_threads.createMany({
        data: {
          id: input.id,
          code: `S-${newHumanCode(6)}`,
          organization_id: input.organizationId,
          store_id: input.storeId ?? null,
          subject: input.subject,
          screen: input.screen ?? null,
          app_version: input.appVersion ?? null,
          created_by: userId,
        },
        skipDuplicates: true,
      });
      if (count === 0) return;
      await tx.support_messages.createMany({
        data: {
          // 最初の 1 通は問い合わせと同じ id。送り直しでも 1 通のまま
          id: input.id,
          thread_id: input.id,
          author_kind: 'member',
          author_id: userId,
          author_name: member.display_name,
          body: input.body,
        },
        skipDuplicates: true,
      });
    });
    return this.detailMine(userId, input.id);
  }

  async replyMine(
    userId: string,
    threadId: string,
    message: { id: string; body: string },
  ): Promise<SupportThreadDetail> {
    await this.transaction.run(async (tx) => {
      const thread = await this.lock(tx, threadId, visibleTo(userId));
      const member = await tx.members.findFirst({
        where: { user_id: userId, organization_id: thread.organization_id },
        select: { display_name: true },
      });
      await this.append(tx, threadId, 'open', {
        ...message,
        author_kind: 'member',
        author_id: userId,
        author_name: member?.display_name ?? null,
      });
    });
    return this.detailMine(userId, threadId);
  }

  // ---- 運営の画面 ----

  async listAll({
    status,
    cursor,
    limit,
  }: z.output<typeof supportListInput>): Promise<Page<SupportThread>> {
    const { db } = this.transaction;
    const rows = await db.support_threads.findMany({
      where: { status },
      // 待たせている順。終わったものは新しい順
      orderBy: [
        { last_message_at: status === 'open' ? 'asc' : 'desc' },
        { id: 'asc' },
      ],
      ...(cursor && /^[0-9a-f-]{36}$/i.test(cursor)
        ? { cursor: { id: cursor }, skip: 1 }
        : {}),
      take: limit + 1,
      include: THREAD,
    });
    const page = rows.slice(0, limit);
    return {
      items: await this.withNames(db, page),
      nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async detailOf(id: string): Promise<SupportThreadDetail> {
    const row = await this.transaction.db.support_threads.findUnique({
      where: { id },
      include: THREAD,
    });
    if (!row) throw notFound('SUPPORT_THREAD_NOT_FOUND');
    return this.detail(row);
  }

  async replyAsOperator(
    operatorId: string,
    threadId: string,
    message: { id: string; body: string },
  ): Promise<SupportThreadDetail> {
    await this.transaction.run(async (tx) => {
      const thread = await this.lock(tx, threadId, {});
      const isNew = await this.append(tx, threadId, 'waiting', {
        ...message,
        author_kind: 'operator',
        author_id: operatorId,
        author_name: OPERATOR_NAME,
      });
      if (!isNew) return;
      const members = await tx.members.findMany({
        where: {
          user_id: thread.created_by,
          organization_id: thread.organization_id,
          status: 'active',
        },
        select: { id: true },
      });
      await publishAlert(tx, {
        event: 'support.replied',
        organizationId: thread.organization_id,
        storeId: thread.store_id,
        memberIds: members.map((row) => row.id),
        params: { subject: thread.subject, threadId },
        key: message.id,
      });
    });
    return this.detailOf(threadId);
  }

  async close(threadId: string): Promise<void> {
    await this.transaction.run(async (tx) => {
      const thread = await this.lock(tx, threadId, {});
      if (thread.status === 'closed') return;
      await tx.support_threads.update({
        where: { id: threadId },
        data: { status: 'closed', updated_at: new Date() },
        select: { id: true },
      });
      await this.audit.record(tx, {
        organizationId: thread.organization_id,
        storeId: thread.store_id,
        action: 'support.closed',
        targetType: 'support_thread',
        targetId: threadId,
      });
    });
  }

  // ---- 内側 ----

  private async lock(
    tx: Tx,
    id: string,
    where: Prisma.support_threadsWhereInput,
  ) {
    await tx.$queryRaw`SELECT 1 FROM business.support_threads WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.support_threads.findFirst({ where: { id, ...where } });
    if (!row) throw notFound('SUPPORT_THREAD_NOT_FOUND');
    return row;
  }

  /** 完了した問い合わせにも書ける。書かれたら、もう一度開く */
  private async append(
    tx: Tx,
    threadId: string,
    status: 'open' | 'waiting',
    message: Omit<Prisma.support_messagesCreateManyInput, 'thread_id'>,
  ): Promise<boolean> {
    const { count } = await tx.support_messages.createMany({
      data: { ...message, thread_id: threadId },
      skipDuplicates: true,
    });
    if (count === 0) return false;
    await tx.support_threads.update({
      where: { id: threadId },
      data: {
        status,
        last_message_at: new Date(),
        updated_at: new Date(),
      },
      select: { id: true },
    });
    return true;
  }

  private async detail(row: Row): Promise<SupportThreadDetail> {
    const { db } = this.transaction;
    const [[thread], messages] = await Promise.all([
      this.withNames(db, [row]),
      db.support_messages.findMany({
        where: { thread_id: row.id },
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
        take: 500,
      }),
    ]);
    return {
      ...thread,
      screen: row.screen,
      appVersion: row.app_version,
      messages: messages.map((message) => ({
        id: message.id,
        authorKind: message.author_kind as SupportMessage['authorKind'],
        authorName: message.author_name,
        body: message.body,
        createdAt: message.created_at.toISOString(),
      })),
    };
  }

  private async withNames(
    db: Tx,
    rows: readonly Row[],
  ): Promise<SupportThread[]> {
    const members = await db.members.findMany({
      where: {
        organization_id: { in: rows.map((row) => row.organization_id) },
        user_id: { in: rows.map((row) => row.created_by) },
      },
      select: { organization_id: true, user_id: true, display_name: true },
    });
    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      organizationId: row.organization_id,
      organizationName: row.organizations.name,
      storeName: row.stores && storeNameOf(row.stores),
      subject: row.subject,
      status: row.status as SupportThread['status'],
      createdByName:
        members.find(
          (member) =>
            member.user_id === row.created_by &&
            member.organization_id === row.organization_id,
        )?.display_name ?? null,
      createdAt: row.created_at.toISOString(),
      lastMessageAt: row.last_message_at.toISOString(),
    }));
  }
}

/** 会社から外れた人には、自分が書いたものも見せない */
const visibleTo = (userId: string): Prisma.support_threadsWhereInput => ({
  organizations: {
    members: { some: { user_id: userId, status: 'active' } },
  },
  OR: [
    { created_by: userId },
    {
      organizations: {
        members: {
          some: {
            user_id: userId,
            status: 'active',
            member_roles: { some: { role: { in: ['owner', 'admin'] } } },
          },
        },
      },
    },
  ],
});
