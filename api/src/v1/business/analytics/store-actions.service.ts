import { Injectable } from '@nestjs/common';
import type { storeActionInput } from '@shared/contracts/analytics';
import type { z } from 'zod';
import { BusinessTransaction } from '../../../core/business';
import { hasBusinessStores } from '../../restaurants/managed-store';

/**
 * #2194 店のページ・地図・電話・サイトを開いた記録。
 *
 * 【設計】
 * - 数えるのはサーバー。同じ人の同じ操作は、同じ店で 1 日 1 回だけ残す（dedupe_key）。
 *   端末が何度送り直しても増えない。
 * - «地図を開いた» を reactions の open_map で送らない。あちらはおすすめの並びの材料なので、
 *   計測のために送ると、一般向けの並びが変わる。
 * - 店の関係者が自分の店を開いたものは、残すが数えない（invalid_reason）。
 */
@Injectable()
export class StoreActionsService {
  constructor(private readonly transaction: BusinessTransaction) {}

  async record(
    restaurantId: string,
    input: z.output<typeof storeActionInput>,
    userId: string,
  ): Promise<void> {
    const { db } = this.transaction;
    if (!(await hasBusinessStores(db))) return;
    await db.$executeRaw`
      INSERT INTO ads.outcome_events (kind, restaurant_id, dish_media_id, actor_user_id, source, dedupe_key, invalid_reason)
      SELECT ${input.action}, rest.id, post.id, ${userId}::uuid, ${input.place},
        concat_ws(':', ${input.action}::text, rest.id, ${userId}::text,
          (now() AT TIME ZONE COALESCE(shop.timezone, 'Asia/Tokyo'))::date),
        CASE WHEN EXISTS (
          SELECT 1 FROM business.members mem
          WHERE mem.organization_id = shop.organization_id AND mem.user_id = ${userId}::uuid AND mem.status = 'active'
        ) THEN 'own_store' END
      FROM restaurants rest
      LEFT JOIN LATERAL (
        SELECT sto.timezone, sto.organization_id FROM business.stores sto
        WHERE sto.restaurant_id = rest.id AND sto.verification_status = 'verified' LIMIT 1
      ) shop ON true
      LEFT JOIN LATERAL (
        SELECT med.id FROM dish_media med JOIN dishes dsh ON dsh.id = med.dish_id
        WHERE med.id = ${input.dishMediaId ?? null}::uuid AND dsh.restaurant_id = rest.id
      ) post ON true
      WHERE rest.id = ${restaurantId}::uuid
      ON CONFLICT (dedupe_key) DO NOTHING`;
  }
}
