import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../../shared/prisma/client';
import { type ActorContext, toAuditActor } from './actor';
import { BusinessContextService } from './business-context';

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
  constructor(private readonly context: BusinessContextService) {}

  async record(
    tx: Prisma.TransactionClient,
    entry: AuditEntry,
    actor: ActorContext = this.context.currentActor(),
  ): Promise<void> {
    const { actorKind, actorId, actorName } = toAuditActor(actor);
    await tx.audit_logs.create({
      data: {
        organization_id: entry.organizationId,
        store_id: entry.storeId ?? null,
        actor_kind: actorKind,
        actor_id: actorId,
        actor_name: actorName,
        action: entry.action,
        target_type: entry.targetType,
        target_id: entry.targetId ?? null,
        detail: entry.detail ?? {},
      },
      select: { id: true },
    });
  }
}
