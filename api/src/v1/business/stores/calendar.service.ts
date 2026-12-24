import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  CalendarEntry,
  CalendarImpact,
  calendarImpactInput,
  calendarRangeInput,
  calendarSaveInput,
  StoreCalendar,
} from '@shared/contracts/stores';
import type { HolidayRule } from '@shared/domain/availability';
import { japaneseHolidayName } from '@shared/domain/holidays';
import {
  addDays,
  dayOfWeek,
  toInstant,
  toServiceTime,
} from '@shared/domain/serviceDate';
import { hoursOnDate, sortSlots } from '@shared/domain/storeHours';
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
import { profileUserId } from './store-actor';
import { StorePublisher } from './store-publisher';
import { calendarToday, fromDateColumn, toDateColumn } from './store-values';

type Change = z.output<typeof calendarImpactInput>;
/** 店が受けた予約。入力の途中（hold）は、数分で消えるか確定するので数えない */
const TAKEN = ['requested', 'confirmed', 'seated', 'paid'];
const IMPACT_LIST = 200;

/** #2194 臨時の休み・ネット受付の停止・特別な日の営業時間 */
@Injectable()
export class CalendarService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly publisher: StorePublisher,
    private readonly ledger: LedgerWriter,
    private readonly audit: AuditService,
  ) {}

  async read(
    store: StoreContext,
    { from, to }: z.output<typeof calendarRangeInput>,
  ): Promise<StoreCalendar> {
    const { db } = this.transaction;
    const { storeId } = store;
    const range = { gte: toDateColumn(from), lte: toDateColumn(to) };
    const row = await this.publisher.readStore(db, storeId);
    const [{ week }, settings, rows, counts] = await Promise.all([
      this.publisher.readWeek(db, row),
      db.store_settings.findUniqueOrThrow({
        where: { store_id: storeId },
        select: { holiday_rule: true },
      }),
      db.calendar_overrides.findMany({
        where: { store_id: storeId, service_date: range },
        orderBy: [
          { service_date: 'asc' },
          { start_minute: 'asc' },
          { id: 'asc' },
        ],
      }),
      db.reservations.groupBy({
        by: ['service_date'],
        where: {
          store_id: storeId,
          service_date: range,
          status: { in: [...TAKEN, 'left'] },
        },
        _count: { _all: true },
        _sum: { party_size: true },
      }),
    ]);
    const holidayRule = settings.holiday_rule as HolidayRule;
    const entries = rows.map(
      (entry): CalendarEntry => ({
        id: entry.id,
        seriesId: entry.series_id,
        serviceDate: fromDateColumn(entry.service_date),
        kind: entry.kind as CalendarEntry['kind'],
        startMinute: entry.start_minute,
        endMinute: entry.end_minute,
        seatTypeId: entry.seat_type_id,
        note: entry.note,
        publicNote: entry.public_note,
      }),
    );
    const countOf = new Map(
      counts.map((item) => [
        fromDateColumn(item.service_date),
        { count: item._count._all, covers: item._sum.party_size ?? 0 },
      ]),
    );
    const days: StoreCalendar['days'][number][] = [];
    for (let date = from; date <= to; date = addDays(date, 1)) {
      const ofDay = entries.filter((entry) => entry.serviceDate === date);
      const hours = hoursOnDate(date, week, ofDay, holidayRule);
      const usual = sortSlots(week[dayOfWeek(date)]);
      days.push({
        date,
        holidayName: japaneseHolidayName(date),
        hours,
        isChanged: JSON.stringify(hours) !== JSON.stringify(usual),
        reservations: countOf.get(date) ?? { count: 0, covers: 0 },
      });
    }
    return { today: calendarToday(row.timeZone), holidayRule, entries, days };
  }

  /** 保存する前に、その日にもう受けている予約を見せる。何も書かない */
  impact(store: StoreContext, change: Change): Promise<CalendarImpact> {
    return this.findAffected(this.transaction.db, store, change);
  }

  async save(
    store: StoreContext,
    actor: ActorContext,
    change: z.output<typeof calendarSaveInput>,
  ): Promise<{ ids: string[] }> {
    const { storeId } = store;
    const dates = [...new Set(change.dates)].sort();
    if (dates[0] < calendarToday(store.timezone)) {
      throw unprocessable('DATE_IN_PAST');
    }
    const { ids, seq } = await this.transaction.run(async (tx) => {
      const seq = await this.ledger.noteStructureChange(
        tx,
        storeId,
        'table',
        storeId,
      );
      // 店の行を握ってから数える。見せた後に入った予約を、黙って «休みの日の予約» にしない
      const affected = await this.findAffected(tx, store, change);
      if (affected.count > change.acknowledgedReservations) {
        throw conflict('RESERVATIONS_AFFECTED', undefined, {
          count: affected.count,
        });
      }
      await this.clearSameKind(tx, storeId, dates, change);
      const windows =
        change.slots.length > 0
          ? change.slots
          : [{ startMinute: null, endMinute: null }];
      const seriesId = dates.length > 1 ? randomUUID() : null;
      const rows = dates.flatMap((date) =>
        windows.map((window) => ({
          id: randomUUID(),
          store_id: storeId,
          service_date: toDateColumn(date),
          kind: change.kind,
          start_minute: window.startMinute,
          end_minute: window.endMinute,
          seat_type_id: change.seatTypeId ?? null,
          series_id: seriesId,
          note: change.note,
          public_note: change.publicNote,
          created_by: profileUserId(actor),
        })),
      );
      await tx.calendar_overrides.createMany({ data: rows });
      await this.publish(tx, storeId);
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId,
        action: 'store.calendar_changed',
        targetType: 'store',
        targetId: storeId,
        detail: {
          kind: change.kind,
          from: dates[0],
          to: dates[dates.length - 1],
          days: dates.length,
          reservations: affected.count,
        },
      });
      return { ids: rows.map((row) => row.id), seq };
    });
    this.ledger.announce(storeId, seq);
    return { ids };
  }

  /** ふだんどおりへ戻す。もう無いものは無視する（2 人が同時に消しても失敗にしない） */
  async remove(store: StoreContext, ids: readonly string[]): Promise<void> {
    const { storeId } = store;
    const seq = await this.transaction.run(async (tx) => {
      const changed = await this.ledger.noteStructureChange(
        tx,
        storeId,
        'table',
        storeId,
      );
      const { count } = await tx.calendar_overrides.deleteMany({
        where: { store_id: storeId, id: { in: [...ids] } },
      });
      await this.publish(tx, storeId);
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId,
        action: 'store.calendar_removed',
        targetType: 'store',
        targetId: storeId,
        detail: { entries: count },
      });
      return changed;
    });
    this.ledger.announce(storeId, seq);
  }

  async saveHolidayRule(store: StoreContext, rule: HolidayRule): Promise<void> {
    const { storeId } = store;
    const seq = await this.transaction.run(async (tx) => {
      const changed = await this.ledger.noteStructureChange(
        tx,
        storeId,
        'table',
        storeId,
      );
      await tx.store_settings.update({
        where: { store_id: storeId },
        data: { holiday_rule: rule, updated_at: new Date() },
        select: { store_id: true },
      });
      await this.publish(tx, storeId);
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId,
        action: 'store.holiday_rule_changed',
        targetType: 'store',
        targetId: storeId,
        detail: { holidayRule: rule },
      });
      return changed;
    });
    this.ledger.announce(storeId, seq);
  }

  private async publish(tx: Tx, storeId: string): Promise<void> {
    const row = await this.publisher.readStore(tx, storeId);
    await this.publisher.writeExceptions(tx, row);
    await this.publisher.notifyChannels(tx, storeId);
  }

  /** 同じ日に入れ直したら置き換わる。休みと特別営業は両立しないので、どちらを入れても前のものが消える */
  private async clearSameKind(
    tx: Tx,
    storeId: string,
    dates: readonly string[],
    change: Change,
  ): Promise<void> {
    const where = {
      store_id: storeId,
      service_date: { in: dates.map(toDateColumn) },
    };
    if (change.kind === 'web_stop') {
      await tx.calendar_overrides.deleteMany({
        where: {
          ...where,
          kind: 'web_stop',
          seat_type_id: change.seatTypeId ?? null,
        },
      });
      return;
    }
    // 1 日のうちの一部だけ休むときは、その日の特別営業の時間を残す
    const isPartOfDay = change.kind === 'closed' && change.slots.length > 0;
    await tx.calendar_overrides.deleteMany({
      where: {
        ...where,
        kind: isPartOfDay ? 'closed' : { in: ['closed', 'special_hours'] },
      },
    });
  }

  private async findAffected(
    db: Tx,
    store: StoreContext,
    change: Change,
  ): Promise<CalendarImpact> {
    // ネット受付を止めても、もう受けた予約はそのまま来てもらえる
    if (change.kind === 'web_stop') {
      return { count: 0, covers: 0, reservations: [] };
    }
    const settings = await db.store_settings.findUniqueOrThrow({
      where: { store_id: store.storeId },
      select: { day_end_hour: true },
    });
    const rows = await db.reservations.findMany({
      where: {
        store_id: store.storeId,
        service_date: { in: change.dates.map(toDateColumn) },
        status: { in: TAKEN },
      },
      orderBy: [{ start_at: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        service_date: true,
        start_at: true,
        end_at: true,
        party_size: true,
        guest_name: true,
        guest_phone_e164: true,
        status: true,
      },
    });
    const affected = rows.filter((row) => {
      if (change.slots.length === 0) return true;
      const start = toServiceTime(
        row.start_at,
        store.timezone,
        settings.day_end_hour,
      ).minute;
      if (change.kind === 'special_hours') {
        return !change.slots.some(
          (slot) => slot.startMinute <= start && start < slot.endMinute,
        );
      }
      const day = fromDateColumn(row.service_date);
      return change.slots.some(
        (slot) =>
          row.start_at < toInstant(day, slot.endMinute, store.timezone) &&
          row.end_at > toInstant(day, slot.startMinute, store.timezone),
      );
    });
    return {
      count: affected.length,
      covers: affected.reduce((sum, row) => sum + row.party_size, 0),
      reservations: affected.slice(0, IMPACT_LIST).map((row) => ({
        id: row.id,
        serviceDate: fromDateColumn(row.service_date),
        startMs: row.start_at.getTime(),
        partySize: row.party_size,
        guestName: row.guest_name,
        phoneTail: row.guest_phone_e164?.slice(-4) ?? null,
        status: row.status,
      })),
    };
  }
}
