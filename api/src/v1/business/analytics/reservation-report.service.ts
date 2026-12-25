import { Injectable } from '@nestjs/common';
import type {
  ReservationReport,
  ReservationReportInput,
  SlotCount,
} from '@shared/contracts/analytics';
import { compareSpan } from '@shared/domain/analytics';
import type { LedgerReasonCode } from '@shared/domain/ledger/reasons';
import { dayOfWeek } from '@shared/domain/serviceDate';
import type { StoreContext } from '../../../core/business';
import {
  type ReservationFacts,
  ReservationFactsService,
  sum,
} from './reservation-facts.service';

/** #2194 予約の分析 */
@Injectable()
export class ReservationReportService {
  constructor(private readonly facts: ReservationFactsService) {}

  async read(
    store: StoreContext,
    { from, to, compare, source, period }: ReservationReportInput,
  ): Promise<ReservationReport> {
    const generatedMs = Date.now();
    const span = { from, to };
    const facts = await this.facts.read(store, {
      span,
      compare: compareSpan(span, compare),
      source,
      period,
    });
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
      generatedMs,
      hidden: store.permissions.has('analytics:read_sales') ? [] : ['sales'],
    };
  }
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
    reasons: [...reasons]
      .map(([reason, counts]) => ({ reason, ...counts }))
      .sort((a, b) => b.groups - a.groups || (a.reason < b.reason ? -1 : 1)),
    slots: [...slots.values()].sort(
      (a, b) => a.dayOfWeek - b.dayOfWeek || a.hour - b.hour,
    ),
  };
}
