import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  hoursImpactInput,
  ReceptionPeriodRow,
  ReservationImpact,
  StoreHours,
  storeHoursInput,
} from '@shared/contracts/stores';
import type {
  CalendarOverride,
  HolidayRule,
} from '@shared/domain/availability';
import { becomesOutside } from '@shared/domain/hoursImpact';
import { toServiceTime } from '@shared/domain/serviceDate';
import {
  findHoursIssues,
  isReceptionSame,
  receptionPeriodsOf,
  sortSlots,
} from '@shared/domain/storeHours';
import type { z } from 'zod';
import {
  type ActorContext,
  AuditService,
  BusinessTransaction,
  conflict,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { LedgerWriter } from '../../../core/ledger';
import { StorePublisher, type StoreRow } from './store-publisher';
import { impactColumns, TAKEN, toImpact } from './reservation-impact';
import { profileUserId } from './store-actor';
import { lockActiveStore } from './store-lock';
import {
  calendarToday,
  fromDateColumn,
  revisionOf,
  toDateColumn,
} from './store-values';

type Input = z.output<typeof storeHoursInput>;
type PeriodDraft = Omit<ReceptionPeriodRow, 'id'> & { id: string | null };

/** ネット受付の最後の入店が、店の営業時間から決められないときの初めの値 */
const DEFAULT_LAST_ENTRY_BEFORE = 90;

/** #2194 営業時間と、ネット受付の時間帯 */
@Injectable()
export class HoursService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly publisher: StorePublisher,
    private readonly ledger: LedgerWriter,
    private readonly audit: AuditService,
  ) {}

  read(store: StoreContext): Promise<StoreHours> {
    return this.readIn(this.transaction.db, store.storeId);
  }

  async readIn(tx: Tx, storeId: string): Promise<StoreHours> {
    const row = await this.publisher.readStore(tx, storeId);
    const { week, source, fetchedAt } = await this.publisher.readWeek(tx, row);
    const settings = await tx.store_settings.findUniqueOrThrow({
      where: { store_id: storeId },
      select: { holiday_rule: true },
    });
    const periods = await this.readPeriods(tx, storeId);
    const lastOrder = await readLastOrder(tx, row);
    const lastEntryMinutesBefore = lastEntryBefore(periods);
    const body = {
      week,
      ...lastOrder,
      holidayRule: settings.holiday_rule as HolidayRule,
      // まだ時間帯が無い店では «同じにする» を初めの値にする
      isReceptionSame:
        periods.length === 0 ||
        (periods.every(isPlain) &&
          isReceptionSame(periods, week, lastEntryMinutesBefore)),
      lastEntryMinutesBefore,
      periods,
    };
    return {
      revision: revisionOf(body),
      ...body,
      source,
      fetchedAt: fetchedAt?.toISOString() ?? null,
      isPublic: row.isVerified && row.restaurantId !== null,
      timeZone: row.timeZone,
    };
  }

  /** 保存する前に、変更によって営業時間外になる予約を返す。何も書かない */
  async impact(
    store: StoreContext,
    input: z.output<typeof hoursImpactInput>,
  ): Promise<ReservationImpact> {
    const { db } = this.transaction;
    const today = toDateColumn(calendarToday(store.timezone));
    const row = await this.publisher.readStore(db, store.storeId);
    const [{ week }, settings, overrides, reservations] = await Promise.all([
      this.publisher.readWeek(db, row),
      db.store_settings.findUniqueOrThrow({
        where: { store_id: store.storeId },
        select: { holiday_rule: true, day_end_hour: true },
      }),
      db.calendar_overrides.findMany({
        where: { store_id: store.storeId, service_date: { gte: today } },
      }),
      db.reservations.findMany({
        where: {
          store_id: store.storeId,
          service_date: { gte: today },
          status: { in: TAKEN },
        },
        orderBy: [{ start_at: 'asc' }, { id: 'asc' }],
        select: impactColumns,
      }),
    ]);
    const before = {
      week,
      holidayRule: settings.holiday_rule as HolidayRule,
    };
    const byDate = new Map<string, CalendarOverride[]>();
    for (const item of overrides) {
      const date = fromDateColumn(item.service_date);
      byDate.set(date, [
        ...(byDate.get(date) ?? []),
        {
          kind: item.kind as CalendarOverride['kind'],
          startMinute: item.start_minute,
          endMinute: item.end_minute,
        },
      ]);
    }
    return toImpact(
      reservations.filter((reservation) => {
        const serviceDate = fromDateColumn(reservation.service_date);
        const { minute } = toServiceTime(
          reservation.start_at,
          store.timezone,
          settings.day_end_hour,
        );
        return becomesOutside(
          { serviceDate, startMinute: minute },
          before,
          input,
          byDate.get(serviceDate) ?? [],
        );
      }),
    );
  }

  /**
   * 1 回の保存で、店ページ・ネット受付・つないでいるサイトの 3 か所へ書く。
   * どれか 1 つでも失敗したら全部戻る（片方だけ変わると、客に見せた時間と受ける時間が食い違う）。
   */
  async save(
    store: StoreContext,
    actor: ActorContext,
    input: Input,
  ): Promise<StoreHours> {
    const week = input.week.map(sortSlots);
    const issues = findHoursIssues(week);
    if (issues.length > 0) {
      throw unprocessable('HOURS_INVALID', undefined, { issues });
    }
    const { storeId } = store;
    const seq = await this.transaction.run(async (tx) => {
      await lockActiveStore(tx, storeId);
      const changed = await this.ledger.noteStructureChange(
        tx,
        storeId,
        'table',
        storeId,
      );
      const before = await this.readIn(tx, storeId);
      if (before.revision !== input.revision)
        throw conflict('EDITED_BY_OTHERS');
      const row = await this.publisher.readStore(tx, storeId);
      const hours = {
        week,
        lastOrderFoodMinutes: input.lastOrderFoodMinutes,
        lastOrderDrinkMinutes: input.lastOrderDrinkMinutes,
      };
      await this.publisher.writeWeek(tx, row, hours);
      if (row.restaurantId) {
        const lastOrder = {
          last_order_food_minutes: input.lastOrderFoodMinutes,
          last_order_drink_minutes: input.lastOrderDrinkMinutes,
          updated_by: profileUserId(actor),
          updated_at: new Date(),
        };
        await tx.restaurant_profiles.upsert({
          where: {
            restaurant_id_owner_store_id: {
              restaurant_id: row.restaurantId,
              owner_store_id: storeId,
            },
          },
          create: {
            restaurant_id: row.restaurantId,
            owner_store_id: storeId,
            ...lastOrder,
          },
          update: { ...lastOrder, lock_no: { increment: 1 } },
          select: { restaurant_id: true },
        });
      }
      await tx.store_settings.update({
        where: { store_id: storeId },
        data: { holiday_rule: input.holidayRule, updated_at: new Date() },
        select: { store_id: true },
      });
      await this.replacePeriods(tx, storeId, periodsOf(input, week));
      await this.publisher.writeExceptions(tx, row);
      await this.publisher.notifyChannels(tx, storeId);
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId,
        action: 'store.hours_changed',
        targetType: 'store',
        targetId: storeId,
        detail: {
          openDays: week.filter((slots) => slots.length > 0).length,
          isReceptionSame: input.isReceptionSame,
          holidayRule: input.holidayRule,
        },
      });
      return changed;
    });
    this.ledger.announce(storeId, seq);
    return this.read(store);
  }

  async readPeriods(tx: Tx, storeId: string): Promise<ReceptionPeriodRow[]> {
    const rows = await tx.service_periods.findMany({
      where: { store_id: storeId, is_active: true },
      orderBy: [{ sort_order: 'asc' }, { start_minute: 'asc' }, { id: 'asc' }],
    });
    return rows.map((period) => ({
      id: period.id,
      name: period.name,
      daysOfWeek: [...period.days_of_week].sort((a, b) => a - b),
      startMinute: period.start_minute,
      endMinute: period.end_minute,
      lastEntryMinute: period.last_entry_minute,
      isWebOpen: period.is_web_open,
      startMinutes: period.start_minutes,
    }));
  }

  /**
   * 時間帯を入れ替える。コース・滞在の規則・これまでの予約が時間帯の ID を指しているので、
   * 同じ時間帯は同じ行のまま直し、無くなった時間帯は消さずに «使わない» にする。
   */
  async replacePeriods(
    tx: Tx,
    storeId: string,
    next: readonly PeriodDraft[],
  ): Promise<void> {
    const current = await this.readPeriods(tx, storeId);
    const unused = new Map(current.map((period) => [period.id, period]));
    const take = (match: (period: ReceptionPeriodRow) => boolean) => {
      const found = [...unused.values()].find(match);
      if (found) unused.delete(found.id);
      return found?.id ?? null;
    };
    // ID が合うもの → 名前が合うもの → 始まりがいちばん近いもの、の順に今の行へ当てる
    const ids = next.map(({ id }) =>
      id ? take((row) => row.id === id) : null,
    );
    next.forEach((period, index) => {
      ids[index] ??= take((row) => row.name === period.name);
    });
    next.forEach((period, index) => {
      ids[index] ??= take(
        (row) => Math.abs(row.startMinute - period.startMinute) <= 120,
      );
    });
    for (const [index, period] of next.entries()) {
      const data = {
        name: period.name,
        days_of_week: [...period.daysOfWeek],
        start_minute: period.startMinute,
        end_minute: period.endMinute,
        last_entry_minute: period.lastEntryMinute,
        is_web_open: period.isWebOpen,
        start_minutes: [...period.startMinutes],
        sort_order: index,
        is_active: true,
        updated_at: new Date(),
      };
      const id = ids[index];
      if (id) {
        await tx.service_periods.update({
          where: { id },
          data,
          select: { id: true },
        });
      } else {
        await tx.service_periods.create({
          data: { id: randomUUID(), store_id: storeId, ...data },
          select: { id: true },
        });
      }
    }
    await tx.service_periods.updateMany({
      where: { store_id: storeId, id: { in: [...unused.keys()] } },
      data: { is_active: false, updated_at: new Date() },
    });
  }
}

/** 一斉スタートや «電話だけの時間帯» は、営業時間からは作れない */
const isPlain = (period: ReceptionPeriodRow) =>
  period.isWebOpen && period.startMinutes.length === 0;

function periodsOf(input: Input, week: Input['week']): PeriodDraft[] {
  if (input.isReceptionSame) {
    return receptionPeriodsOf(week, input.lastEntryMinutesBefore).map(
      (period) => ({ ...period, id: null, isWebOpen: true, startMinutes: [] }),
    );
  }
  return (input.periods ?? []).map(({ id, ...period }) => ({
    ...period,
    id: id ?? null,
    daysOfWeek: [...new Set(period.daysOfWeek)].sort((a, b) => a - b),
    startMinutes: [...new Set(period.startMinutes)].sort((a, b) => a - b),
  }));
}

/** いまの時間帯から «閉店の何分前まで» を読み戻す。短い時間帯は開店で頭打ちになっているので、いちばん長いもの */
function lastEntryBefore(periods: readonly ReceptionPeriodRow[]): number {
  if (periods.length === 0) return DEFAULT_LAST_ENTRY_BEFORE;
  return Math.max(
    0,
    Math.max(
      ...periods.map((period) => period.endMinute - period.lastEntryMinute),
    ),
  );
}

async function readLastOrder(
  tx: Tx,
  store: StoreRow,
): Promise<{
  lastOrderFoodMinutes: number | null;
  lastOrderDrinkMinutes: number | null;
}> {
  if (!store.restaurantId) {
    return {
      lastOrderFoodMinutes: store.draftHours?.lastOrderFoodMinutes ?? null,
      lastOrderDrinkMinutes: store.draftHours?.lastOrderDrinkMinutes ?? null,
    };
  }
  const row = await tx.restaurant_profiles.findUnique({
    where: {
      restaurant_id_owner_store_id: {
        restaurant_id: store.restaurantId,
        owner_store_id: store.id,
      },
    },
    select: { last_order_food_minutes: true, last_order_drink_minutes: true },
  });
  return {
    lastOrderFoodMinutes: row?.last_order_food_minutes ?? null,
    lastOrderDrinkMinutes: row?.last_order_drink_minutes ?? null,
  };
}
