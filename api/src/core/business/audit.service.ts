import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../../shared/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { type ActorContext, toAuditActor } from './actor';
import { publishAuditAlert } from './alert-publisher';
import { BusinessContextService, type RequestOrigin } from './business-context';
import { contentHash } from './content-hash';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export type AuditEntry = {
  organizationId: string;
  storeId?: string | null;
  /** `member.role_changed` のように «対象.したこと(過去形)» */
  action: string;
  targetType: string;
  targetId?: string | null;
  /**
   * 変わったこと。⚠️ 客の氏名・連絡先・メモ、鍵・PIN の値は入れない。
   * 値を残してよいのは役割・状態・数のような «それ自体は秘密でないもの» だけ。
   */
  detail?: { [key: string]: Json };
};

/**
 * #2194 設定・権限・お金の操作の履歴（`business.audit_logs`。追記だけ）。
 *
 * 【設計】必ず本体の変更と同じトランザクション（`tx`）で書く。後から書くと、
 * «変わったのに履歴が無い» が起きる。予約の変更は `booking.reservation_events` に残るので、ここへは書かない。
 */
@Injectable()
export class AuditService {
  constructor(
    private readonly context: BusinessContextService,
    private readonly prisma: PrismaService,
  ) {}

  async record(
    tx: Prisma.TransactionClient,
    entry: AuditEntry,
    actor: ActorContext = this.context.currentActor(),
  ): Promise<void> {
    const columns = actorColumns(actor);
    const { id } = await tx.audit_logs.create({
      data: {
        ...columns,
        ...originColumns(this.context.origin()),
        approval_id: this.context.approvalId() ?? null,
        organization_id: entry.organizationId,
        store_id: entry.storeId ?? null,
        action: entry.action,
        target_type: entry.targetType,
        target_id: entry.targetId ?? null,
        detail: entry.detail ?? {},
      },
      select: { id: true },
    });
    await publishAuditAlert(tx, {
      ...entry,
      auditId: id,
      actorId: columns.actor_id,
      actorName: columns.actor_name,
    });
  }

  /**
   * 権限が無くて断った操作。同じ人の同じ操作は 1 分に 1 行だけ残す
   * （消せない表なので、押し続けるだけで埋められないように）。
   */
  async recordDenied(
    entry: {
      organizationId: string;
      storeId?: string;
      permission: string;
      actor: ActorContext;
    },
    origin: RequestOrigin,
  ): Promise<void> {
    const actor = actorColumns(entry.actor);
    const same = {
      organization_id: entry.organizationId,
      store_id: entry.storeId ?? null,
      actor_id: actor.actor_id,
      device_id: actor.device_id,
      result: 'denied',
      target_id: entry.permission,
    };
    await this.prisma.prisma.$transaction(async (tx) => {
      // 同時に断られたぶんは、先に鍵を取った 1 本だけが書く（この表に «同じ» を表す一意キーは無い）
      const [lock] = await tx.$queryRaw<{ is_mine: boolean }[]>`
        SELECT pg_try_advisory_xact_lock(hashtextextended(${contentHash(same)}, 0)) AS is_mine`;
      if (!lock.is_mine) return;
      const recent = await tx.audit_logs.count({
        where: { ...same, created_at: { gt: new Date(Date.now() - 60_000) } },
      });
      if (recent > 0) return;
      await tx.audit_logs.createMany({
        data: {
          ...actor,
          ...originColumns(origin),
          ...same,
          action: 'permission.denied',
          target_type: 'permission',
        },
      });
    });
  }
}

const actorColumns = (actor: ActorContext) => {
  const { actorKind, actorId, actorName } = toAuditActor(actor);
  return {
    actor_kind: actorKind,
    actor_id: actorId,
    actor_name: actorName,
    device_id: 'deviceId' in actor ? actor.deviceId : null,
    client_ref:
      actor.kind === 'api_key'
        ? actor.apiKeyId
        : actor.kind === 'store_ai'
          ? actor.connectionId
          : null,
    on_behalf_of: actor.kind === 'store_ai' ? actor.memberId : null,
  };
};
const originColumns = (origin?: RequestOrigin) => ({
  request_id: origin?.requestId ?? null,
  ip: origin?.ip ?? null,
  user_agent: origin?.userAgent ?? null,
  session_ref: origin?.sessionId ?? null,
});
