import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  type createStaffInput,
  pinLengthOf,
  type StaffSummary,
  type updateStaffInput,
} from '@shared/contracts/identity';
import type { BusinessRole } from '@shared/domain/permissions';
import type { z } from 'zod';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import {
  hashPin,
  isWeakPin,
  SECRET_VERSION,
} from '../../../core/business/secrets';

/** 10 回まちがえたら、店長が番号を決め直すまで止まる */
export const STAFF_BLOCK_AT = 10;

/** #2194 店の名簿。共用端末の 担当者の選択画面に並ぶ人で、自分のログイン（メンバー）を持たない人もいる */
@Injectable()
export class StaffService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  async list(storeId: string): Promise<StaffSummary[]> {
    const staff = await this.transaction.db.staff.findMany({
      where: { store_id: storeId },
      orderBy: [{ is_active: 'desc' }, { sort_order: 'asc' }, { name: 'asc' }],
      take: 500,
    });
    return staff.map((row) => ({
      id: row.id,
      name: row.name,
      role: row.role as BusinessRole,
      isActive: row.is_active,
      hasPin: row.pin_hash !== null,
      isPinBlocked: row.pin_failed_count >= STAFF_BLOCK_AT,
      sortOrder: row.sort_order,
      memberId: row.member_id,
      leftOn: row.left_on?.toISOString().slice(0, 10) ?? null,
    }));
  }

  async create(
    store: StoreContext,
    input: z.output<typeof createStaffInput>,
  ): Promise<{ id: string }> {
    const id = input.id ?? randomUUID();
    return this.transaction.run(async (tx) => {
      const { count } = await tx.staff.createMany({
        data: {
          id,
          store_id: store.storeId,
          name: input.name,
          role: input.role,
          // 追加した人は 担当者の選択画面の最後に並ぶ
          sort_order: await this.nextOrder(tx, store.storeId),
        },
        skipDuplicates: true,
      });
      if (count === 0) {
        // 同じ ID の送り直しなら 1 回目の結果。別の店の人の ID なら断る
        const mine = await tx.staff.count({
          where: { id, store_id: store.storeId },
        });
        if (mine === 0) throw conflict('ALREADY_EXISTS');
        return { id };
      }
      await this.record(tx, store, 'staff.created', id, { role: input.role });
      if (input.memberId) await this.linkMember(tx, store, id, input.memberId);
      if (input.pin) await this.writePin(tx, store, id, input.pin);
      return { id };
    });
  }

  async update(
    store: StoreContext,
    staffId: string,
    input: z.output<typeof updateStaffInput>,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const staff = await this.findActive(tx, store, staffId);
      const isPinKept =
        input.role === undefined ||
        pinLengthOf(input.role) === pinLengthOf(staff.role as BusinessRole);
      await tx.staff.update({
        where: { id: staffId },
        data: {
          name: input.name,
          role: input.role,
          ...(input.memberId === null ? { member_id: null } : {}),
          ...(isPinKept ? {} : { pin_hash: null, pin_key_version: null }),
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
        select: { id: true },
      });
      if (input.memberId) {
        await this.linkMember(tx, store, staffId, input.memberId);
      }
      // 役割を下げた人が、開いたままの端末で前の役割の操作を続けないように
      if (input.role !== undefined && input.role !== staff.role) {
        await endStaffSessions(tx, { staff_id: staffId }, 'revoked');
      }
      await this.record(tx, store, 'staff.updated', staffId, {
        ...(input.role !== undefined && input.role !== staff.role
          ? { rolesBefore: [staff.role], rolesAfter: [input.role] }
          : {}),
      });
    });
  }

  async setPin(store: StoreContext, staffId: string, pin: string) {
    await this.transaction.run((tx) => this.writePin(tx, store, staffId, pin));
  }

  /** 退職。暗証番号を削除し、担当者の選択画面から外す。名前は予約の履歴のために残る */
  async leave(store: StoreContext, staffId: string): Promise<void> {
    await this.transaction.run(async (tx) => {
      const count = await markStaffLeft(
        tx,
        Prisma.sql`f.id = ${staffId}::uuid AND f.store_id = ${store.storeId}::uuid`,
      );
      if (count === 0) {
        const isLeft = await tx.staff.count({
          where: { id: staffId, store_id: store.storeId },
        });
        if (isLeft === 0) throw notFound('STAFF_NOT_FOUND');
        return;
      }
      await endStaffSessions(tx, { staff_id: staffId }, 'revoked');
      await this.record(tx, store, 'staff.left', staffId);
    });
  }

  /** 戻ってきた。番号は決め直す */
  async return(store: StoreContext, staffId: string): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { count } = await tx.staff.updateMany({
        where: { id: staffId, store_id: store.storeId, is_active: false },
        data: {
          is_active: true,
          left_on: null,
          sort_order: await this.nextOrder(tx, store.storeId),
          updated_at: new Date(),
          lock_no: { increment: 1 },
        },
      });
      if (count === 0) {
        await this.findActive(tx, store, staffId);
        return;
      }
      await this.record(tx, store, 'staff.returned', staffId);
    });
  }

  /** 担当者の選択画面に並べる順。一覧に無い人（ほかの人がいま追加した）は、後ろにそのまま残る */
  async reorder(
    store: StoreContext,
    staffIds: readonly string[],
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      await tx.$executeRaw`
        UPDATE business.staff f SET sort_order = o.position, updated_at = now()
        FROM unnest(${[...staffIds]}::uuid[]) WITH ORDINALITY AS o(staff_id, position)
        WHERE f.id = o.staff_id AND f.store_id = ${store.storeId}::uuid`;
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'staff.reordered',
        targetType: 'store',
        targetId: store.storeId,
      });
    });
  }

  // ---- 内側 ----

  private async nextOrder(tx: Tx, storeId: string): Promise<number> {
    const { _max } = await tx.staff.aggregate({
      where: { store_id: storeId },
      _max: { sort_order: true },
    });
    return (_max.sort_order ?? 0) + 1;
  }

  private async findActive(tx: Tx, store: StoreContext, staffId: string) {
    const staff = await tx.staff.findFirst({
      where: { id: staffId, store_id: store.storeId, is_active: true },
      select: { role: true },
    });
    if (!staff) throw notFound('STAFF_NOT_FOUND');
    return staff;
  }

  /** 会社から外したときに番号も止まるよう、本人のログインと結び付ける。1 つの店で 1 人に 1 つ */
  private async linkMember(
    tx: Tx,
    store: StoreContext,
    staffId: string,
    memberId: string,
  ): Promise<void> {
    const member = await tx.members.findFirst({
      where: {
        id: memberId,
        organization_id: store.organizationId,
        status: 'active',
      },
      select: { id: true },
    });
    if (!member) throw notFound('MEMBER_NOT_FOUND');
    const other = await tx.staff.count({
      where: {
        store_id: store.storeId,
        member_id: memberId,
        id: { not: staffId },
        is_active: true,
      },
    });
    if (other > 0) throw conflict('ALREADY_EXISTS');
    await tx.staff.update({
      where: { id: staffId },
      data: { member_id: memberId },
      select: { id: true },
    });
  }

  private async writePin(
    tx: Tx,
    store: StoreContext,
    staffId: string,
    pin: string,
  ): Promise<void> {
    const staff = await this.findActive(tx, store, staffId);
    const length = pinLengthOf(staff.role as BusinessRole);
    if (pin.length !== length) {
      throw unprocessable('PIN_LENGTH', undefined, { length });
    }
    if (isWeakPin(pin)) throw unprocessable('PIN_TOO_SIMPLE');
    await tx.staff.update({
      where: { id: staffId },
      data: {
        pin_hash: hashPin(staffId, pin),
        pin_key_version: SECRET_VERSION,
        pin_updated_at: new Date(),
        pin_failed_count: 0,
        pin_locked_until: null,
        lock_no: { increment: 1 },
      },
      select: { id: true },
    });
    await endStaffSessions(tx, { staff_id: staffId }, 'revoked');
    await this.record(tx, store, 'staff.pin_changed', staffId);
  }

  private record(
    tx: Tx,
    store: StoreContext,
    action: string,
    staffId: string,
    detail?: Record<string, string | string[]>,
  ): Promise<void> {
    return this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType: 'staff',
      targetId: staffId,
      detail,
    });
  }
}

/** 辞めた日は店の暦の日。サーバーの日付で書くと、朝の操作が前の日になる */
export function markStaffLeft(tx: Tx, where: Prisma.Sql): Promise<number> {
  return tx.$executeRaw`
    UPDATE business.staff f SET is_active = false, pin_hash = NULL, pin_key_version = NULL,
      left_on = (now() AT TIME ZONE s.timezone)::date, updated_at = now(), lock_no = f.lock_no + 1
    FROM business.stores s
    WHERE s.id = f.store_id AND f.left_on IS NULL AND ${where}`;
}

export async function endStaffSessions(
  tx: Tx,
  where: Prisma.staff_sessionsWhereInput,
  reason: 'switched' | 'revoked',
): Promise<void> {
  await tx.staff_sessions.updateMany({
    where: { ...where, ended_at: null },
    data: { ended_at: new Date(), end_reason: reason },
  });
}
