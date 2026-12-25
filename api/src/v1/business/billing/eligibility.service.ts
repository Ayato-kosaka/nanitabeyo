import { Injectable } from '@nestjs/common';
import { type EligibilityDay, planFromRow } from '@shared/domain/billing';
import {
  type CheckResult,
  judgeRule,
  type StoreFacts,
} from '@shared/domain/eligibility';
import { addDays, dayOfWeek } from '@shared/domain/serviceDate';
import type { Prisma } from '../../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../../core/business';
import { AppLoggerService } from '../../../core/logger/logger.service';
import { countListedMenuPhotos } from '../../dish-media/store-photos';
import { StorePublisher } from '../stores/store-publisher';
import { fromDateColumn, toDateColumn } from '../stores/store-values';
import { billingToday, dateIn, daysSince } from './billing-dates';

/** 判定をさかのぼって読む日数。猶予と、数えない日が続いた場合の両方に足りる長さ */
const HISTORY_DAYS = 130;
const POS_WINDOW_DAYS = 92;
/** 毎週の営業時間が決まっていれば、先の日もすべて決まっている */
const HOURS_KNOWN_DAYS = 31;

export type Judgement = EligibilityDay & { checks: readonly CheckResult[] };

/** #2197 割引の条件の、毎日の判定（`payments.eligibility_snapshots`）。規則は shared/domain/eligibility.ts */
@Injectable()
export class Eligibility {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly publisher: StorePublisher,
    private readonly logger: AppLoggerService,
  ) {}

  /** 契約のある店舗を 1 日 1 回判定する。同じ日にもう一度動かすと、その日の判定を置き換える */
  async judgeAll(): Promise<number> {
    const { db } = this.transaction;
    const contracts = await db.subscriptions.findMany({
      where: { status: { not: 'cancelled' } },
      select: { store_id: true, plan_versions: true },
    });
    let count = 0;
    for (const { store_id: storeId, plan_versions: row } of contracts) {
      try {
        await this.judge(storeId, row);
        count += 1;
      } catch (error) {
        this.logger.error('BillingEligibilityFailed', 'Eligibility', {
          storeId,
          name: (error as Error).name,
        });
      }
    }
    return count;
  }

  /** 契約した日にも呼ぶ。翌日の判定まで «未判定» のままにしない */
  async judge(
    storeId: string,
    plan: Parameters<typeof planFromRow>[0],
    tx: Tx = this.transaction.db,
  ): Promise<void> {
    const date = billingToday();
    const rules = planFromRow(plan).discountRules.filter(
      (rule) => rule.kind === 'eligibility',
    );
    if (rules.length === 0) return;
    const { facts, isPosDown } = await this.factsOf(tx, storeId, date);
    for (const rule of rules) {
      const { isMet, checks } = judgeRule(rule.checks, facts);
      const judged = {
        is_met: isMet,
        // 連携の障害で届いていない日を、店舗の責任にしない
        is_excused:
          isPosDown && rule.checks.some((check) => check.check === 'pos_days'),
        detail: { checks } as unknown as Prisma.InputJsonObject,
      };
      const key = {
        store_id: storeId,
        date: toDateColumn(date),
        rule: rule.rule,
      };
      await tx.eligibility_snapshots.upsert({
        where: { store_id_date_rule: key },
        create: { ...key, ...judged },
        update: judged,
        select: { rule: true },
      });
    }
  }

  async history(
    tx: Tx,
    storeIds: readonly string[],
    today: string,
  ): Promise<Map<string, Judgement[]>> {
    const rows = await tx.eligibility_snapshots.findMany({
      where: {
        store_id: { in: [...storeIds] },
        date: { gte: toDateColumn(addDays(today, -HISTORY_DAYS)) },
      },
      orderBy: { date: 'asc' },
    });
    const found = new Map<string, Judgement[]>();
    for (const row of rows) {
      const days = found.get(row.store_id) ?? [];
      days.push({
        date: fromDateColumn(row.date),
        rule: row.rule,
        isMet: row.is_met,
        isExcused: row.is_excused,
        checks: (row.detail as { checks?: CheckResult[] }).checks ?? [],
      });
      found.set(row.store_id, days);
    }
    return found;
  }

  private async factsOf(
    tx: Tx,
    storeId: string,
    today: string,
  ): Promise<{ facts: StoreFacts; isPosDown: boolean }> {
    const row = await this.publisher.readStore(tx, storeId);
    const { week } = await this.publisher.readWeek(tx, row);
    const { info_confirmed_at: confirmedAt } =
      await tx.stores.findUniqueOrThrow({
        where: { id: storeId },
        select: { info_confirmed_at: true },
      });
    const items = {
      deleted_at: null,
      is_hidden: false,
      restaurant_menus: {
        owner_store_id: storeId,
        is_published: true,
        deleted_at: null,
      },
    };
    const menuItems = await tx.restaurant_menu_items.count({ where: items });
    const pricedMenuItems = await tx.restaurant_menu_items.count({
      where: { ...items, price_amount: { not: null } },
    });
    // 店舗の外観・内観の写真は任意なので、条件に数えない
    const photos = await countListedMenuPhotos(tx, storeId);
    const pos = await tx.channel_connections.findFirst({
      where: {
        store_id: storeId,
        kind: 'pos',
        status: { not: 'disconnected' },
      },
      select: { status: true, created_at: true },
      orderBy: { created_at: 'desc' },
    });
    return {
      facts: {
        isVerified: row.isVerified,
        hoursDays: week.some((slots) => slots.length > 0)
          ? HOURS_KNOWN_DAYS
          : 0,
        menuItems,
        pricedMenuItems,
        photos,
        freshDays:
          confirmedAt === null ? null : daysSince(dateIn(confirmedAt), today),
        posDays:
          pos &&
          (await this.posDays(tx, {
            storeId,
            timeZone: row.timeZone,
            restaurantId: row.restaurantId,
            openDays: week.map((slots) => slots.length > 0),
            from: dateIn(pos.created_at, row.timeZone),
            today,
          })),
      },
      isPosDown: pos?.status === 'error',
    };
  }

  /** つないだ日から昨日までの営業日ごとに、POS から会計か来店が届いたか。今日はまだ終わっていない */
  private async posDays(
    tx: Tx,
    input: {
      storeId: string;
      timeZone: string;
      restaurantId: string | null;
      openDays: readonly boolean[];
      from: string;
      today: string;
    },
  ): Promise<{ isMet: boolean; isExcused: boolean }[]> {
    const { storeId, timeZone, restaurantId, today } = input;
    const oldest = addDays(today, -POS_WINDOW_DAYS);
    const from = input.from > oldest ? input.from : oldest;
    const arrived = await tx.$queryRaw<{ date: string }[]>`
      SELECT DISTINCT ((tkt.opened_at AT TIME ZONE ${timeZone})
        - make_interval(hours => COALESCE(sst.day_end_hour, 29) - 24))::date::text AS date
      FROM booking.pos_tickets tkt LEFT JOIN booking.store_settings sst ON sst.store_id = tkt.store_id
      WHERE tkt.store_id = ${storeId}::uuid AND tkt.opened_at >= ${from}::date - 1`;
    const range = { gte: toDateColumn(from), lt: toDateColumn(today) };
    const closed = restaurantId
      ? await tx.restaurant_hours_exceptions.findMany({
          where: {
            restaurant_id: restaurantId,
            is_closed: true,
            exception_date: range,
          },
          select: { exception_date: true },
        })
      : [];
    const excused = await tx.eligibility_snapshots.findMany({
      where: { store_id: storeId, is_excused: true, date: range },
      select: { date: true },
    });
    const has = new Set(arrived.map((row) => row.date));
    const off = new Set(
      closed.map((row) => fromDateColumn(row.exception_date)),
    );
    const down = new Set(excused.map((row) => fromDateColumn(row.date)));
    const days: { isMet: boolean; isExcused: boolean }[] = [];
    for (let date = from; date < today; date = addDays(date, 1)) {
      const isMet = has.has(date);
      // 休みの日は数えない。休みでも会計が届いていれば、営業した日として数える
      if (!isMet && (off.has(date) || !input.openDays[dayOfWeek(date)])) {
        continue;
      }
      days.push({ isMet, isExcused: down.has(date) });
    }
    return days;
  }
}
