import { Injectable } from '@nestjs/common';
import {
  AuditService,
  BusinessTransaction,
  type StoreContext,
  tooManyRequests,
} from '../../../../core/business';

const DAY_MS = 86_400_000;

/**
 * #2197 1 店舗が 24 時間に、読み取り・翻訳・録音の変換を呼べる回数。
 *
 * 【設計】呼ぶ前に 1 行を残し、その行数を数える。呼んだ後に数えると、画面を何枚も開いて同時に
 * 送ったときに上限を超える。失敗した分も数えるのは、費用が掛かっているため。
 */
@Injectable()
export class AssistantQuota {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  async take(
    store: StoreContext,
    action:
      | `menu.${'photo_read' | 'translated'}`
      | `booking_memo.${'transcribed' | 'completed'}`,
    max: number,
    targetId: string | null = null,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`${action}:${store.storeId}`}))`;
      const used = await tx.audit_logs.count({
        where: {
          store_id: store.storeId,
          action,
          created_at: { gte: new Date(Date.now() - DAY_MS) },
        },
      });
      if (used >= max)
        throw tooManyRequests('TOO_MANY_REQUESTS', 'daily limit', { max });
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action,
        targetType: action.split('.')[0],
        targetId,
      });
    });
  }
}
