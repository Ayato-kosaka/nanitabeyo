import { Injectable } from '@nestjs/common';
import { isOnePerKind, type MenuKind } from '@shared/domain/menu';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  type Tx,
} from '../../../core/business';

const SCHEDULER: ActorContext = { kind: 'system', job: 'menu_publish' };
type Target = {
  id: string;
  kind: string;
  storeId: string;
  organizationId: string;
};

/**
 * #2197 メニューの公開と、公開の予約。
 *
 * 【設計】
 * - 出すのと下げるのを 1 つのトランザクションで行う。同じ種類が 2 つ見える瞬間も、何も無い瞬間も作らない。
 * - 下げたメニューは消さずに «前の版» として残る。戻すのは、もう一度公開するだけ。
 * - 予約の時刻は、見回り（`/internal/menus/publish-due`）のほかに、メニューを読む口も確かめる。
 *   見回りが遅れても、客に古いメニューを見せない。
 */
@Injectable()
export class MenuPublisher {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  async publishIn(
    tx: Tx,
    target: Target,
    serviceDate: string,
    actor?: ActorContext,
  ): Promise<{ id: string; name: string }[]> {
    const { id, storeId, organizationId } = target;
    const replaced = isOnePerKind(target.kind as MenuKind)
      ? await tx.restaurant_menus.findMany({
          where: {
            owner_store_id: storeId,
            kind: target.kind,
            is_published: true,
            id: { not: id },
          },
          select: { id: true, name: true },
        })
      : [];
    const now = new Date();
    if (replaced.length > 0) {
      const ids = replaced.map((menu) => menu.id);
      await tx.restaurant_menus.updateMany({
        where: { id: { in: ids } },
        data: {
          is_published: false,
          updated_at: now,
          lock_no: { increment: 1 },
        },
      });
      // 差し替えた日に «今日だけ売り切れ» が消えて、無い品の注文を受けないように
      await tx.$executeRaw`
        UPDATE restaurant_menu_items item SET sold_out_on = before.sold_out_on
        FROM restaurant_menu_items before
        WHERE item.menu_id = ${id}::uuid AND item.deleted_at IS NULL AND item.sold_out_on IS NULL
          AND before.menu_id = ANY(${ids}::uuid[]) AND before.deleted_at IS NULL
          AND before.sold_out_on >= ${serviceDate}::date AND before.name = item.name`;
    }
    await tx.restaurant_menus.update({
      where: { id },
      data: {
        is_published: true,
        publish_at: null,
        updated_at: now,
        lock_no: { increment: 1 },
      },
      select: { id: true },
    });
    await this.audit.record(
      tx,
      {
        organizationId,
        storeId,
        action: 'menu.published',
        targetType: 'menu',
        targetId: id,
        detail: { replaced: replaced.map((menu) => menu.id) },
      },
      actor,
    );
    return replaced;
  }

  /** 時刻の来た予約を公開する。何度・何台から同時に呼んでもよい */
  async publishDue(storeId?: string): Promise<number> {
    const due = await this.transaction.db.$queryRaw<
      { id: string; store_id: string; service_date: string }[]
    >`
      SELECT menu.id, menu.owner_store_id AS store_id,
        ((now() AT TIME ZONE store.timezone) - make_interval(hours => COALESCE(settings.day_end_hour, 29) - 24))::date::text
          AS service_date
      FROM restaurant_menus menu
      JOIN business.stores store ON store.id = menu.owner_store_id
        AND store.verification_status = 'verified' AND store.status <> 'closed'
      LEFT JOIN booking.store_settings settings ON settings.store_id = store.id
      WHERE menu.publish_at <= now() AND NOT menu.is_published AND menu.deleted_at IS NULL
        ${storeId ? Prisma.sql`AND menu.owner_store_id = ${storeId}::uuid` : Prisma.empty}
      ORDER BY menu.publish_at, menu.id
      LIMIT 200`;
    let published = 0;
    for (const { id, store_id, service_date } of due) {
      published += await this.transaction.run(async (tx) => {
        await lockMenus(tx, store_id);
        // 待っている間に、ほかの 1 台が公開したか、店が予約を取りやめたかもしれない
        const menu = await tx.restaurant_menus.findFirst({
          where: {
            id,
            is_published: false,
            deleted_at: null,
            publish_at: { lte: new Date() },
          },
          select: { kind: true },
        });
        if (!menu) return 0;
        const store = await tx.stores.findUniqueOrThrow({
          where: { id: store_id },
          select: { organization_id: true },
        });
        await this.publishIn(
          tx,
          {
            id,
            kind: menu.kind,
            storeId: store_id,
            organizationId: store.organization_id,
          },
          service_date,
          SCHEDULER,
        );
        return 1;
      });
    }
    return published;
  }
}

/** «同じ種類は 1 つ» と並び順を、同時に来た 2 つの操作で崩さない */
export const lockMenus = (tx: Tx, storeId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`menus:${storeId}`}, 0))`;
