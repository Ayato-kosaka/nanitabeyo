import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  claimDeviceInput,
  createDeviceCodeInput,
  createStaffInput,
  DeviceCode,
  DeviceCredential,
  DeviceHeartbeatResult,
  deviceHeartbeatInput,
  DeviceSummary,
  StaffMember,
  StaffSessionResult,
  StaffSummary,
  stepUpInput,
  StepUpResult,
} from '@shared/contracts/identity';
import { pinLengthOf } from '@shared/contracts/identity';
import type { BusinessRole } from '@shared/domain/permissions';
import type { z } from 'zod';
import {
  type ActorContext,
  AuditService,
  badRequest,
  BusinessTransaction,
  conflict,
  type DeviceAccess,
  forbidden,
  notFound,
  type StoreContext,
  tooManyRequests,
  type Tx,
  unprocessable,
} from '../../../core/business';
import {
  DEVICE_TOKEN_PREFIX,
  hashPairingCode,
  hashPin,
  hashSecret,
  isSameText,
  isWeakPin,
  newHumanCode,
  newSecret,
  normalizeHumanCode,
  SECRET_VERSION,
  STAFF_SESSION_PREFIX,
  STEP_UP_PREFIX,
} from '../../../core/business/secrets';
import { stepUpHash } from '../../../core/business/business-access.guard';
import { retryAfter } from './second-factor.service';

const PAIRING_MINUTES = 10;
/** 人ごと: 5 回で 5 分、10 回で店長が決め直すまで。端末ごと: 20 回で 15 分 */
const STAFF_PAUSE_AT = 5;
const STAFF_BLOCK_AT = 10;
const DEVICE_PAUSE_AT = 20;
const STEP_UP_MINUTES = 5;

const userIdOf = (actor: ActorContext) =>
  'userId' in actor && actor.userId ? actor.userId : null;

/** #2194 店に置く共用端末と、その前に立つ人（PIN） */
@Injectable()
export class DevicesService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  // ---- 端末 ----

  async createCode(
    store: StoreContext,
    actor: ActorContext,
    input: z.output<typeof createDeviceCodeInput>,
  ): Promise<DeviceCode> {
    const code = newHumanCode(8);
    const expiresAt = new Date(Date.now() + PAIRING_MINUTES * 60_000);
    await this.transaction.run(async (tx) => {
      await tx.device_pairings.create({
        data: {
          store_id: store.storeId,
          code_hash: hashPairingCode(code),
          name: input.name,
          max_role: input.maxRole,
          created_by: userIdOf(actor)!,
          expires_at: expiresAt,
        },
        select: { id: true },
      });
      await this.record(tx, store, 'device.code_issued', 'device', null, {
        maxRole: input.maxRole,
      });
    });
    return {
      code: `${code.slice(0, 4)}-${code.slice(4)}`,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /** 端末でコードを打つ。コードは 1 回だけ。鍵はこの返事にしか出ない */
  async claim(
    input: z.output<typeof claimDeviceInput>,
  ): Promise<DeviceCredential> {
    const key = newSecret(DEVICE_TOKEN_PREFIX);
    return this.transaction.run(async (tx) => {
      const [pairing] = await tx.$queryRaw<
        {
          id: string;
          store_id: string;
          name: string;
          max_role: string;
          created_by: string;
          organization_id: string;
        }[]
      >`
        UPDATE business.device_pairings p SET used_at = now()
        FROM business.stores s
        WHERE p.code_hash = ${hashPairingCode(normalizeHumanCode(input.code))}
          AND p.used_at IS NULL AND p.expires_at > now()
          AND s.id = p.store_id AND s.status <> 'closed'
        RETURNING p.id, p.store_id, p.name, p.max_role, p.created_by, s.organization_id`;
      if (!pairing) throw badRequest('DEVICE_CODE_INVALID');
      const device = await tx.devices.create({
        data: {
          store_id: pairing.store_id,
          name: pairing.name,
          max_role: pairing.max_role,
          token_hash: hashSecret(key),
          registered_by: pairing.created_by,
          device_pairings: { connect: { id: pairing.id } },
        },
        select: { id: true },
      });
      await this.audit.record(
        tx,
        {
          organizationId: pairing.organization_id,
          storeId: pairing.store_id,
          action: 'device.registered',
          targetType: 'device',
          targetId: device.id,
        },
        { kind: 'device', deviceId: device.id, name: pairing.name },
      );
      return {
        deviceId: device.id,
        key,
        name: pairing.name,
        storeId: pairing.store_id,
      };
    });
  }

  async list(storeId: string): Promise<DeviceSummary[]> {
    const devices = await this.transaction.db.devices.findMany({
      where: { store_id: storeId },
      orderBy: [
        { revoked_at: { sort: 'desc', nulls: 'first' } },
        { created_at: 'asc' },
      ],
      take: 100,
    });
    return devices.map((device) => ({
      id: device.id,
      name: device.name,
      status: device.revoked_at ? 'revoked' : 'active',
      maxRole: device.max_role as BusinessRole,
      lastSeenAt: device.last_seen_at?.toISOString() ?? null,
      appVersion: device.app_version,
      pendingCount: device.pending_count,
      createdAt: device.created_at.toISOString(),
    }));
  }

  async revoke(
    store: StoreContext,
    actor: ActorContext,
    deviceId: string,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { count } = await tx.devices.updateMany({
        where: { id: deviceId, store_id: store.storeId },
        data: { revoked_at: new Date(), revoked_by: userIdOf(actor) },
      });
      if (count === 0) throw notFound('DEVICE_NOT_FOUND');
      await endSessions(tx, { device_id: deviceId }, 'revoked');
      await this.record(tx, store, 'device.revoked', 'device', deviceId);
    });
  }

  async heartbeat(
    deviceId: string,
    input: z.output<typeof deviceHeartbeatInput>,
  ): Promise<DeviceHeartbeatResult> {
    const key = newSecret(DEVICE_TOKEN_PREFIX);
    const rotated = await this.transaction.run(async (tx) => {
      await tx.devices.update({
        where: { id: deviceId },
        data: {
          last_seen_at: new Date(),
          app_version: input.appVersion ?? undefined,
          last_synced_seq: input.lastSyncedSeq ?? undefined,
          pending_count: input.pendingCount,
        },
        select: { id: true },
      });
      if (!input.acceptsNewKey) return 0;
      return tx.$executeRaw`
        UPDATE business.devices SET previous_token_hash = token_hash,
          previous_valid_until = now() + interval '24 hours',
          token_hash = ${hashSecret(key)}, token_rotated_at = now()
        WHERE id = ${deviceId}::uuid AND token_rotated_at < now() - interval '1 day'
          AND (previous_valid_until IS NULL OR previous_valid_until <= now())`;
    });
    return { newKey: rotated > 0 ? key : null, serverTimeMs: Date.now() };
  }

  // ---- 人と PIN ----

  /** «だれ？» の一覧。PIN を決めていない人は出さない（選んでも入れない） */
  async roster(storeId: string): Promise<StaffMember[]> {
    const staff = await this.transaction.db.staff.findMany({
      where: { store_id: storeId, is_active: true, pin_hash: { not: null } },
      orderBy: [{ sort_order: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, role: true },
    });
    return staff.map(toMember);
  }

  async listStaff(storeId: string): Promise<StaffSummary[]> {
    const staff = await this.transaction.db.staff.findMany({
      where: { store_id: storeId },
      orderBy: [{ is_active: 'desc' }, { sort_order: 'asc' }, { name: 'asc' }],
    });
    return staff.map((row) => ({
      id: row.id,
      name: row.name,
      role: row.role as BusinessRole,
      isActive: row.is_active,
      hasPin: row.pin_hash !== null,
      isPinBlocked: row.pin_failed_count >= STAFF_BLOCK_AT,
      sortOrder: row.sort_order,
    }));
  }

  async createStaff(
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
      await this.record(tx, store, 'staff.created', 'staff', id, {
        role: input.role,
      });
      if (input.pin) await this.writePin(tx, store, id, input.pin);
      return { id };
    });
  }

  async setPin(store: StoreContext, staffId: string, pin: string) {
    await this.transaction.run((tx) => this.writePin(tx, store, staffId, pin));
  }

  private async writePin(
    tx: Tx,
    store: StoreContext,
    staffId: string,
    pin: string,
  ): Promise<void> {
    const staff = await tx.staff.findFirst({
      where: { id: staffId, store_id: store.storeId, is_active: true },
      select: { role: true },
    });
    if (!staff) throw notFound('STAFF_NOT_FOUND');
    if (pin.length !== pinLengthOf(staff.role as BusinessRole)) {
      throw unprocessable('PIN_LENGTH', undefined, {
        length: pinLengthOf(staff.role as BusinessRole),
      });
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
    await endSessions(tx, { staff_id: staffId }, 'revoked');
    await this.record(tx, store, 'staff.pin_changed', 'staff', staffId);
  }

  /** 名前を選んで PIN を打つ。通れば、次の操作から «その人» になる */
  async openSession(
    store: StoreContext,
    deviceId: string,
    input: { staffId: string; pin: string },
  ): Promise<StaffSessionResult> {
    const staff = await this.checkPin(store.storeId, deviceId, input);
    const token = newSecret(STAFF_SESSION_PREFIX);
    const expiresAt = new Date(Date.now() + 12 * 60 * 60_000);
    await this.transaction.run(async (tx) => {
      // 端末の前にいるのは 1 人。前の人の鍵は、ここで終わる
      await endSessions(tx, { device_id: deviceId }, 'switched');
      await tx.staff_sessions.create({
        data: {
          store_id: store.storeId,
          device_id: deviceId,
          staff_id: input.staffId,
          token_hash: hashSecret(token),
          expires_at: expiresAt,
        },
        select: { id: true },
      });
    });
    return {
      token,
      expiresAt: expiresAt.toISOString(),
      member: toMember({
        id: input.staffId,
        name: staff.name,
        role: staff.role,
      }),
    };
  }

  /** «交代» を押した。端末は «だれ？» に戻る */
  async closeSession(deviceId: string): Promise<void> {
    await this.transaction.run((tx) =>
      endSessions(tx, { device_id: deviceId }, 'switched'),
    );
  }

  /**
   * 店長が «この 1 回だけ» 許す。操作者は店長に替わらない（店長が離れたあと、
   * スタッフが店長のまま操作を続けないように）。許しは、これから送る要求の中身に付く。
   */
  async approveOnce(
    store: StoreContext,
    actor: Extract<ActorContext, { deviceId: string }>,
    way: ReturnType<DeviceAccess> | undefined,
    input: z.output<typeof stepUpInput>,
  ): Promise<StepUpResult> {
    if (way !== 'ask_manager') throw conflict('STEP_UP_NOT_APPLICABLE');
    const staff = await this.checkPin(store.storeId, actor.deviceId, input);
    if (staff.role !== 'manager') throw forbidden('PERMISSION_DENIED');
    const token = newSecret(STEP_UP_PREFIX);
    const expiresAt = new Date(Date.now() + STEP_UP_MINUTES * 60_000);
    await this.transaction.run(async (tx) => {
      const { id } = await tx.step_up_approvals.create({
        data: {
          store_id: store.storeId,
          requested_by_staff_id: actor.kind === 'staff' ? actor.staffId : null,
          approver_staff_id: input.staffId,
          permission: input.permission,
          target_type: 'request',
          target_id: `${input.method} ${input.path}`,
          body_hash: stepUpHash(input.method, input.path, input.body),
          token_hash: hashSecret(token),
          expires_at: expiresAt,
        },
        select: { id: true },
      });
      await this.audit.record(
        tx,
        {
          organizationId: store.organizationId,
          storeId: store.storeId,
          action: 'step_up.approved',
          targetType: 'step_up_approval',
          targetId: id,
          detail: { permission: input.permission },
        },
        {
          kind: 'staff',
          deviceId: actor.deviceId,
          staffId: input.staffId,
          name: staff.name,
        },
      );
    });
    return { token, expiresAt: expiresAt.toISOString() };
  }

  private async checkPin(
    storeId: string,
    deviceId: string,
    input: { staffId: string; pin: string },
  ): Promise<{ name: string; role: string }> {
    const staff = await this.countAttempt(storeId, deviceId, input.staffId);
    if (!isSameText(staff.pin_hash, hashPin(input.staffId, input.pin))) {
      // 401 にしない。画面は 401 を «端末のログインが切れた» と読む
      throw unprocessable('STAFF_PIN_WRONG', undefined, {
        remaining: (STAFF_BLOCK_AT - staff.failed) % STAFF_PAUSE_AT,
      });
    }
    await this.transaction.run(async (tx) => {
      await tx.staff.update({
        where: { id: input.staffId },
        data: { pin_failed_count: 0, pin_locked_until: null },
        select: { id: true },
      });
      await tx.devices.update({
        where: { id: deviceId },
        data: { failed_pin_count: 0, pin_locked_until: null },
        select: { id: true },
      });
    });
    return staff;
  }

  /**
   * 照合の前に 1 回ぶん数える。数えてから照合するので、同時に何本投げても上限を超えて照合されない。
   */
  private async countAttempt(
    storeId: string,
    deviceId: string,
    staffId: string,
  ) {
    return this.transaction.run(async (tx) => {
      const [device] = await tx.$queryRaw<{ ok: boolean }[]>`
        UPDATE business.devices SET
          failed_pin_count = CASE WHEN pin_locked_until IS NULL THEN failed_pin_count + 1 ELSE 1 END,
          pin_locked_until = CASE WHEN pin_locked_until IS NULL AND failed_pin_count + 1 >= ${DEVICE_PAUSE_AT}
            THEN now() + interval '15 minutes' END
        WHERE id = ${deviceId}::uuid AND (pin_locked_until IS NULL OR pin_locked_until <= now())
        RETURNING true AS ok`;
      if (!device) {
        const { pin_locked_until } = await tx.devices.findUniqueOrThrow({
          where: { id: deviceId },
          select: { pin_locked_until: true },
        });
        throw tooManyRequests('TOO_MANY_ATTEMPTS', 'device is paused', {
          retryAfterSeconds: retryAfter(pin_locked_until),
        });
      }
      const [staff] = await tx.$queryRaw<
        { name: string; role: string; pin_hash: string; failed: number }[]
      >`
        UPDATE business.staff SET
          pin_failed_count = pin_failed_count + 1,
          pin_locked_until = CASE WHEN (pin_failed_count + 1) % ${STAFF_PAUSE_AT} = 0
            THEN now() + interval '5 minutes' END
        WHERE id = ${staffId}::uuid AND store_id = ${storeId}::uuid AND is_active AND pin_hash IS NOT NULL
          AND pin_failed_count < ${STAFF_BLOCK_AT}
          AND (pin_locked_until IS NULL OR pin_locked_until <= now())
        RETURNING name, role, pin_hash, pin_failed_count AS failed`;
      if (staff) return staff;
      const found = await tx.staff.findFirst({
        where: {
          id: staffId,
          store_id: storeId,
          is_active: true,
          pin_hash: { not: null },
        },
        select: { pin_failed_count: true, pin_locked_until: true },
      });
      if (!found) throw notFound('STAFF_NOT_FOUND');
      if (found.pin_failed_count >= STAFF_BLOCK_AT) {
        throw tooManyRequests('STAFF_PIN_BLOCKED', 'reset the PIN');
      }
      throw tooManyRequests('TOO_MANY_ATTEMPTS', 'staff is paused', {
        retryAfterSeconds: retryAfter(found.pin_locked_until),
      });
    });
  }

  private record(
    tx: Tx,
    store: StoreContext,
    action: string,
    targetType: string,
    targetId: string | null,
    detail?: Record<string, string>,
  ): Promise<void> {
    return this.audit.record(tx, {
      organizationId: store.organizationId,
      storeId: store.storeId,
      action,
      targetType,
      targetId,
      detail,
    });
  }
}

const toMember = (row: {
  id: string;
  name: string;
  role: string;
}): StaffMember => ({
  id: row.id,
  name: row.name,
  role: row.role as BusinessRole,
  pinLength: pinLengthOf(row.role as BusinessRole),
});

async function endSessions(
  tx: Tx,
  where: { device_id: string } | { staff_id: string },
  reason: 'switched' | 'revoked',
): Promise<void> {
  await tx.staff_sessions.updateMany({
    where: { ...where, ended_at: null },
    data: { ended_at: new Date(), end_reason: reason },
  });
}
