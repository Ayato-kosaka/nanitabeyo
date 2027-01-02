import { Injectable } from '@nestjs/common';
import type {
  ReservationReport,
  ReservationReportInput,
  SlotCount,
} from '@shared/contracts/analytics';
import { compareSpan, isRecorded } from '@shared/domain/analytics';
import type { LedgerReasonCode } from '@shared/domain/ledger/reasons';
import { addDays, dayOfWeek } from '@shared/domain/serviceDate';
import type { StoreContext } from '../../../core/business';
import { MovedSeats } from './moved-seats.service';
import {
  type ReservationFacts,
  ReservationFactsService,
  sum,
} from './reservation-facts.service';

/** #2194 予約の分析 */
@Injectable()
export class ReservationReportService {
  constructor(
    private readonly facts: ReservationFactsService,
    private readonly movedSeats: MovedSeats,
  ) {}

  async read(
    store: StoreContext,
    { from, to, compare, source, period }: ReservationReportInput,
  ): Promise<ReservationReport> {
    const generatedMs = Date.now();
    const span = { from, to };
    const before = compareSpan(span, compare);
    const [facts, moved, movedBefore] = await Promise.all([
      this.facts.read(store, { span, compare: before, source, period }),
      this.movedSeats.read(store.storeId, span),
      before && this.movedSeats.read(store.storeId, before),
    ]);
    const isComparable =
      before !== null && isRecorded(before, facts.recordedFrom);
    return {
      from,
      to,
      recordedFrom: facts.recordedFrom,
      ...facts.series,
      currency: facts.currency,
      breakdowns: facts.breakdowns,
      slots: facts.slots,
      openDays: facts.openDays,
      openHours: facts.openHours,
      periods: facts.periods.map(({ id, name, startMinute, endMinute }) => ({
        id,
        name,
        startMinute,
        endMinute,
      })),
      stay: facts.stay,
      declined: declinedOf(facts),
      moved: {
        groups: sum(moved, 'groups'),
        people: sum(moved, 'people'),
        confirmed: sum(moved, 'confirmed'),
        previousGroups:
          isComparable && movedBefore ? sum(movedBefore, 'groups') : null,
      },
      seatingDays: datesIn(from, to).map((date) => ({
        date,
        declined: sum(
          facts.declined.current.filter((row) => row.date === date),
          'groups',
        ),
        moved: moved.find((row) => row.date === date)?.groups ?? 0,
      })),
      generatedMs,
      hidden: store.permissions.has('analytics:read_sales') ? [] : ['sales'],
    };
  }
}

function datesIn(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);
  return dates;
}

function declinedOf({
  declined: { current, previous },
}: ReservationFacts): ReservationReport['declined'] {
  const reasons = new Map<
    LedgerReasonCode,
    { groups: number; previousGroups: number | null }
  >();
  const reasonOf = (reason: LedgerReasonCode) => {
    const found = reasons.get(reason) ?? {
      groups: 0,
      previousGroups: previous && 0,
    };
    reasons.set(reason, found);
    return found;
  };
  for (const row of current) reasonOf(row.reason).groups += row.groups;
  for (const row of previous ?? []) {
    reasonOf(row.reason).previousGroups! += row.groups;
  }
  const slots = new Map<string, SlotCount>();
  for (const { date, hour, groups, people } of current) {
    // 時刻を聞く前に断ったものは、時間帯に入れない
    if (hour === null) continue;
    const weekday = dayOfWeek(date);
    const slot = slots.get(`${weekday}:${hour}`);
    slots.set(`${weekday}:${hour}`, {
      dayOfWeek: weekday,
      hour,
      groups: groups + (slot?.groups ?? 0),
      people: people + (slot?.people ?? 0),
    });
  }
  return {
    groups: sum(current, 'groups'),
    people: sum(current, 'people'),
    recovered: sum(current, 'recovered'),
    previousGroups: previous && sum(previous, 'groups'),
    reasons: [...reasons]
      .map(([reason, counts]) => ({ reason, ...counts }))
      .sort((a, b) => b.groups - a.groups || (a.reason < b.reason ? -1 : 1)),
    slots: [...slots.values()].sort(
      (a, b) => a.dayOfWeek - b.dayOfWeek || a.hour - b.hour,
    ),
  };
}
