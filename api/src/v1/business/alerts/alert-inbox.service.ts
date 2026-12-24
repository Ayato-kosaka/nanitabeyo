import { Injectable } from '@nestjs/common';
import type {
  AlertItem,
  alertListInput,
  AlertList,
} from '@shared/contracts/alerts';
import {
  alertPath,
  type AlertParams,
  alertText,
  isAlertEvent,
} from '@shared/domain/alerts';
import type { z } from 'zod';
import { BusinessTransaction } from '../../../core/business';
import type { Prisma } from '../../../../../shared/prisma/client';
import { STORE_NAME, storeNameOf } from '../stores/store-name';

type ListInput = z.output<typeof alertListInput>;

/** #2194 画面の「通知」。読むだけのもの。対応が必要なものは受付箱に出す */
@Injectable()
export class AlertInboxService {
  constructor(private readonly transaction: BusinessTransaction) {}

  async list(userId: string, input: ListInput): Promise<AlertList> {
    const { db } = this.transaction;
    const mine = ofUser(userId);
    const rows = await db.alert_deliveries.findMany({
      where: {
        ...mine,
        ...(input.storeId ? { store_id: input.storeId } : {}),
        ...(input.isUnread ? { read_at: null } : {}),
        ...(input.event ? { event: { in: [...input.event] } } : {}),
      },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      ...(input.cursor && isUuid(input.cursor)
        ? { cursor: { id: input.cursor }, skip: 1 }
        : {}),
      take: input.limit + 1,
      include: {
        organizations: { select: { name: true } },
        stores: { select: STORE_NAME },
      },
    });
    const page = rows.slice(0, input.limit);
    return {
      items: page.map(toItem),
      nextCursor: rows.length > input.limit ? (page.at(-1)?.id ?? null) : null,
      unreadCount: await this.countUnread(userId),
    };
  }

  countUnread(userId: string): Promise<number> {
    return this.transaction.db.alert_deliveries.count({
      where: { ...ofUser(userId), read_at: null },
    });
  }

  async read(userId: string, ids?: readonly string[]): Promise<void> {
    await this.transaction.db.alert_deliveries.updateMany({
      where: {
        ...ofUser(userId),
        read_at: null,
        ...(ids ? { id: { in: [...ids] } } : {}),
      },
      data: { read_at: new Date() },
    });
  }
}

/** 会社から外れた人には、その会社の通知を出さない */
const ofUser = (userId: string): Prisma.alert_deliveriesWhereInput => ({
  channel: 'screen',
  members: { user_id: userId, status: 'active' },
});
const isUuid = (value: string) => /^[0-9a-f-]{36}$/i.test(value);

type Row = Prisma.alert_deliveriesGetPayload<{
  include: {
    organizations: { select: { name: true } };
    stores: { select: typeof STORE_NAME };
  };
}>;
function toItem(row: Row): AlertItem {
  const params = {
    storeName: row.stores && storeNameOf(row.stores),
    ...(row.payload as AlertParams & { threadId?: string }),
  };
  const event = isAlertEvent(row.event) ? row.event : 'organization.changed';
  return {
    id: row.id,
    event,
    organizationId: row.organization_id,
    organizationName: row.organizations.name,
    storeId: row.store_id,
    storeName: row.stores && storeNameOf(row.stores),
    ...alertText(event, params),
    path: alertPath(event, row.store_id, params),
    createdAt: row.created_at.toISOString(),
    isRead: row.read_at !== null,
  };
}
