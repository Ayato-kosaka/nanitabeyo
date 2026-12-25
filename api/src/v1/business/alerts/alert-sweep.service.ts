import { Injectable } from '@nestjs/common';
import {
  ALERT_OF_INBOX,
  ALERT_OF_INBOX_CODE,
  type AlertEvent,
  sendsEmail,
} from '@shared/domain/alerts';
import type { InboxKind } from '@shared/domain/ledger/types';
import {
  dayOfWeek,
  toInstant,
  toServiceTime,
} from '@shared/domain/serviceDate';
import { BusinessTransaction, type Tx } from '../../../core/business';
import type { Prisma } from '../../../../../shared/prisma/client';
import { defaultDailyMinute, readRules } from './alert-settings.service';

/** 入ってすぐ対応されたものは送らない。古いものを、設定を変えた後にまとめて送らない */
const SETTLE_MS = 20_000;
const LOOKBACK_MS = 15 * 60_000;
/** 同じ予約の通知は、この間に 1 通まで。続けて変わったときは、最後の内容で 1 通にする */
const MERGE_MS = 3 * 60_000;
/** 毎朝の一覧は、時刻を過ぎてからこの間だけ送る（夕方に設定した店舗へ、その日の朝の分を送らない） */
const DAILY_WINDOW_MS = 60 * 60_000;

type Item = {
  id: string;
  store_id: string;
  organization_id: string;
  kind: InboxKind;
  code: string | null;
  reservation_id: string | null;
  created_at: Date;
  is_today: boolean | null;
};
type Recipient = { id: string; events: string[] };

/**
 * #2194 店舗の宛先へ送るメールを積む。
 *
 * 【設計】予約を変更する側に「メールを送る」を書かない。受付箱に入ったものを後から見て積むので、
 * どの経路（ネット・電話の AI・サイトコントローラー）の予約でも漏れず、
 * 店舗がその場で対応したものは送らない。
 */
@Injectable()
export class AlertSweepService {
  constructor(private readonly transaction: BusinessTransaction) {}

  /** 何度呼んでも、同じ出来事は同じ宛先に 1 通だけ */
  async collect(now = new Date()): Promise<{ queued: number }> {
    const { db } = this.transaction;
    const items = await db.$queryRaw<Item[]>`
      SELECT i.id, i.store_id, s.organization_id, i.kind, i.payload->>'code' AS code, i.reservation_id, i.created_at,
        b.service_date = ((${now}::timestamptz AT TIME ZONE s.timezone)
          - make_interval(hours => COALESCE(c.day_end_hour, 29) - 24))::date AS is_today
      FROM booking.inbox_items i
        JOIN business.stores s ON s.id = i.store_id AND NOT s.is_demo AND s.status <> 'closed'
        LEFT JOIN booking.store_settings c ON c.store_id = s.id
        LEFT JOIN booking.reservations b ON b.id = i.reservation_id
      WHERE i.status = 'open'
        AND i.created_at > ${new Date(now.getTime() - LOOKBACK_MS)}
        AND i.created_at <= ${new Date(now.getTime() - SETTLE_MS)}
      ORDER BY i.created_at, i.id
      LIMIT 1000`;
    const byStore = new Map<string, Item[]>();
    for (const item of items) {
      byStore.set(item.store_id, [...(byStore.get(item.store_id) ?? []), item]);
    }
    let queued = 0;
    for (const [storeId, list] of byStore) {
      const [rules, recipients] = await Promise.all([
        readRules(db, storeId),
        this.recipientsOf(list[0].organization_id, storeId),
      ]);
      if (recipients.length === 0) continue;
      for (const item of list) {
        const event = eventOf(item);
        if (!event || !sendsEmail(event, rules)) continue;
        for (const recipient of recipients) {
          if (!receives(recipient, event)) continue;
          queued += await this.queue(item, event, recipient, now);
        }
      }
    }
    return { queued };
  }

  private queue(
    item: Item,
    event: AlertEvent,
    recipient: Recipient,
    now: Date,
  ): Promise<number> {
    return this.transaction.run(async (tx) => {
      const sendAfter = item.reservation_id
        ? await this.slotOf(tx, item.reservation_id, recipient.id, now)
        : now;
      return this.insert(tx, {
        organization_id: item.organization_id,
        store_id: item.store_id,
        event,
        recipient_id: recipient.id,
        dedupe_key: `inbox:${item.id}:${recipient.id}`,
        payload: { reservationId: item.reservation_id, kind: item.kind },
        // すでに送信を待っている 1 通があれば、その中に最新の内容が入る
        ...(sendAfter
          ? { send_after: sendAfter }
          : { status: 'skipped', error_code: 'merged' }),
      });
    });
  }

  /** この予約の次の 1 通を送ってよい時刻。まだ送っていない 1 通があれば null */
  private async slotOf(
    tx: Tx,
    reservationId: string,
    recipientId: string,
    now: Date,
  ): Promise<Date | null> {
    const recent = await tx.alert_deliveries.findMany({
      where: {
        recipient_id: recipientId,
        channel: 'email',
        created_at: { gt: new Date(now.getTime() - LOOKBACK_MS) },
        payload: { path: ['reservationId'], equals: reservationId },
        status: { in: ['queued', 'sent'] },
      },
      select: { status: true, sent_at: true },
    });
    if (recent.some((row) => row.status === 'queued')) return null;
    const last = Math.max(
      0,
      ...recent.map((row) => row.sent_at?.getTime() ?? 0),
    );
    return new Date(Math.max(now.getTime(), last + MERGE_MS));
  }

  /** 毎朝の予約一覧。店舗の時刻で見る */
  async collectDailyLists(now = new Date()): Promise<{ queued: number }> {
    const { db } = this.transaction;
    const stores = await db.$queryRaw<
      {
        id: string;
        organization_id: string;
        timezone: string;
        day_end_hour: number;
      }[]
    >`
      SELECT s.id, s.organization_id, s.timezone, COALESCE(c.day_end_hour, 29) AS day_end_hour
      FROM business.stores s LEFT JOIN booking.store_settings c ON c.store_id = s.id
      WHERE s.status = 'active' AND NOT s.is_demo
        AND EXISTS (SELECT 1 FROM business.alert_recipients a
          WHERE a.organization_id = s.organization_id AND (a.store_id = s.id OR a.store_id IS NULL)
            AND a.verified_at IS NOT NULL AND a.stopped_at IS NULL)`;
    let queued = 0;
    for (const store of stores) {
      const { serviceDate } = toServiceTime(
        now,
        store.timezone,
        store.day_end_hour,
      );
      const rules = await readRules(db, store.id);
      const event = 'reservation.daily_list';
      if (!sendsEmail(event, rules)) continue;
      const minute = await this.dailyMinute(
        store.id,
        serviceDate,
        rules.find((row) => row.event === event)?.sendAtMinute ?? null,
      );
      if (minute === null) continue;
      const dueMs = toInstant(serviceDate, minute, store.timezone).getTime();
      const late = now.getTime() - dueMs;
      if (late < 0 || late >= DAILY_WINDOW_MS) continue;
      const recipients = await this.recipientsOf(
        store.organization_id,
        store.id,
      );
      for (const recipient of recipients) {
        if (!receives(recipient, event)) continue;
        queued += await this.insert(db, {
          organization_id: store.organization_id,
          store_id: store.id,
          event,
          recipient_id: recipient.id,
          dedupe_key: `${event}:${store.id}:${serviceDate}:${recipient.id}`,
          payload: { serviceDate },
          send_after: now,
        });
      }
    }
    return { queued };
  }

  /** その日の一覧を送る時刻。営業も予約も無い日は送らない */
  private async dailyMinute(
    storeId: string,
    serviceDate: string,
    chosen: number | null,
  ): Promise<number | null> {
    const { db } = this.transaction;
    const [periods, count] = await Promise.all([
      db.service_periods.aggregate({
        where: {
          store_id: storeId,
          is_active: true,
          days_of_week: { has: dayOfWeek(serviceDate) },
        },
        _min: { start_minute: true },
      }),
      db.reservations.count({
        where: {
          store_id: storeId,
          service_date: new Date(serviceDate),
          status: { in: ['confirmed', 'requested'] },
        },
      }),
    ]);
    const earliest = periods._min.start_minute;
    if (earliest === null && count === 0) return null;
    return chosen ?? defaultDailyMinute(earliest);
  }

  private async recipientsOf(
    organizationId: string,
    storeId: string,
  ): Promise<Recipient[]> {
    return this.transaction.db.alert_recipients.findMany({
      where: {
        organization_id: organizationId,
        OR: [{ store_id: storeId }, { store_id: null }],
        verified_at: { not: null },
        stopped_at: null,
      },
      select: { id: true, events: true },
    });
  }

  private async insert(
    tx: Tx,
    row: Omit<Prisma.alert_deliveriesCreateManyInput, 'channel'>,
  ): Promise<number> {
    const { count } = await tx.alert_deliveries.createMany({
      data: { channel: 'email', ...row },
      skipDuplicates: true,
    });
    return row.status === 'skipped' ? 0 : count;
  }
}

function eventOf(item: Item): AlertEvent | null {
  const byCode = ALERT_OF_INBOX_CODE[item.code ?? ''];
  if (byCode !== undefined) return byCode;
  const event = ALERT_OF_INBOX[item.kind];
  return event === 'reservation.new_today' && item.is_today === false
    ? 'reservation.new_later'
    : event;
}
const receives = (recipient: Recipient, event: AlertEvent) =>
  recipient.events.length === 0 || recipient.events.includes(event);
