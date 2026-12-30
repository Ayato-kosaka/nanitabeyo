import { Injectable } from '@nestjs/common';
import type {
  AvailabilityInput,
  DeclinedEntries,
  declinedInput,
  DeclinedRecord,
  DeclinedSummary,
  MovePlan,
  MovePlanInput,
  RecordDeclinedInput,
  StoreAvailability,
} from '@shared/contracts/booking';
import { planMoveMany } from '@shared/domain/ledger/bulk';
import { declinedReasonOf } from '@shared/domain/ledger/declined';
import { judgePlacement } from '@shared/domain/ledger/select';
import type { LedgerState } from '@shared/domain/ledger/types';
import { toInstant } from '@shared/domain/serviceDate';
import type { z } from 'zod';
import { BusinessTransaction, type StoreContext } from '../../../core/business';
import { DeclinedRequests } from '../../guest-booking/declined-requests';
import {
  type AskOptions,
  GuestAvailability,
  type GuestParty,
} from '../../guest-booking/guest-availability';
import { GuestStores } from '../../guest-booking/guest-stores';

type Count = { count: number; covers: number };

/** #2194 店の人の «この人数、入る？»。入らないときの案と、断った数、まとめて動かす前の案 */
@Injectable()
export class StoreAvailabilityService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly stores: GuestStores,
    private readonly availability: GuestAvailability,
    private readonly declinedRequests: DeclinedRequests,
  ) {}

  async find(
    { storeId }: StoreContext,
    /** `courses`: 複数のコース・人数と異なる数量で確認する場合。画面は courseId（全員が同じコース）を使う */
    input: AvailabilityInput & Pick<GuestParty, 'courses'>,
  ): Promise<StoreAvailability> {
    const { date, minute, exceptReservationId } = input;
    const state = await this.readDay(
      storeId,
      date,
      exceptReservationId ? [exceptReservationId] : [],
    );
    const party: GuestParty = {
      partySize: input.partySize,
      childCount: input.childCount,
      seatTypeId: input.seatTypeId,
      courses:
        input.courses ??
        (input.courseId
          ? [{ courseId: input.courseId, quantity: input.partySize }]
          : []),
    };
    const options: AskOptions = {
      channel: 'staff',
      exceptReservationId,
      durationMinutes: input.durationMinutes,
      // 席の移動を確認して登録できるのは、新しい予約だけ
      proposesMoves: !exceptReservationId,
    };
    const result = await this.availability.judgeDay(state, party, options);
    if (minute === undefined) {
      return { ...result, seatTypes: [], alternatives: null };
    }
    const seatTypes = state.seatTypes.map(({ id, name }) => {
      const { isAvailable, remainingTables } = judgeAt(state, minute, {
        ...party,
        seatTypeId: id,
        exceptId: exceptReservationId,
        durationMinutes: input.durationMinutes,
      });
      return { id, name, isAvailable, remainingTables };
    });
    const isOpen = result.slots.some(
      (slot) => slot.minute === minute && slot.isAvailable,
    );
    if (isOpen) return { ...result, seatTypes, alternatives: null };
    const store = await this.stores.ofReservation(this.transaction.db, storeId);
    const found = await this.availability.alternatives(
      store,
      { state, slots: result.slots },
      minute,
      party,
      options,
    );
    return {
      ...result,
      seatTypes,
      alternatives: {
        times: found.times.map(({ startMs, minute: at }) => ({
          startMs,
          minute: at,
        })),
        days: found.days,
        stores: found.stores,
        canWait: found.canWait,
      },
    };
  }

  async movePlan(
    { storeId }: StoreContext,
    { date, ...input }: MovePlanInput,
  ): Promise<MovePlan> {
    return planMoveMany(await this.readDay(storeId, date), input, Date.now());
  }

  // ---- 断った数 ----

  /** 理由は画面に聞かず、そのときの台帳から決める */
  async recordDeclined(
    { storeId }: StoreContext,
    { id, date, minute, partySize, source }: RecordDeclinedInput,
  ): Promise<DeclinedRecord> {
    const state = await this.readDay(storeId, date);
    const { reason, isFull } = declinedReasonOf(
      state,
      { minute, partySize },
      Date.now(),
    );
    await this.declinedRequests.recordByStaff(id, {
      storeId,
      serviceDate: date,
      minute,
      partySize,
      source,
      reason,
      alternatives: null,
    });
    return { id, reason, isFull };
  }

  async cancelDeclined({ storeId }: StoreContext, id: string): Promise<void> {
    await this.declinedRequests.cancelByStaff(storeId, id);
  }

  declinedEntries(
    { storeId }: StoreContext,
    date: string,
  ): Promise<DeclinedEntries> {
    return this.declinedRequests.entriesOf(storeId, date);
  }

  async declined(
    { storeId }: StoreContext,
    { from, to }: z.output<typeof declinedInput>,
  ): Promise<DeclinedSummary> {
    const rows = await this.transaction.db.declined_requests.findMany({
      where: {
        store_id: storeId,
        service_date: { gte: new Date(from), lte: new Date(to) },
      },
      select: {
        service_date: true,
        start_minute: true,
        party_size: true,
        source: true,
        reason: true,
        reservations: { select: { status: true } },
      },
    });
    type Row = (typeof rows)[number];
    const total = (list: readonly Row[]): Count => ({
      count: list.length,
      covers: list.reduce((sum, row) => sum + row.party_size, 0),
    });
    const by = <K>(keyOf: (row: Row) => K): [K, Row[]][] => {
      const groups = new Map<K, Row[]>();
      for (const row of rows) {
        const key = keyOf(row);
        groups.set(key, [...(groups.get(key) ?? []), row]);
      }
      return [...groups].sort(([a], [b]) => (a < b ? -1 : 1));
    };
    const mostFirst = (a: Count, b: Count) => b.count - a.count;
    return {
      ...total(rows),
      recoveredCount: rows.filter(
        ({ reservations: made }) => made && made.status !== 'deleted',
      ).length,
      byDate: by((row) => row.service_date.toISOString().slice(0, 10)).map(
        ([date, list]) => ({ date, ...total(list) }),
      ),
      // 時刻を聞く前に断ったもの（人数が合わないなど）は、時刻が無い
      byHour: by((row) => Math.floor((row.start_minute ?? -1) / 60))
        .filter(([hour]) => hour >= 0)
        .map(([hour, list]) => ({ hour, ...total(list) })),
      byReason: by((row) => row.reason)
        .map(([reason, list]) => ({
          reason: reason as DeclinedSummary['byReason'][number]['reason'],
          ...total(list),
        }))
        .sort(mostFirst),
      bySource: by((row) => row.source)
        .map(([source, list]) => ({
          source: source as DeclinedSummary['bySource'][number]['source'],
          ...total(list),
        }))
        .sort(mostFirst),
    };
  }

  private async readDay(
    storeId: string,
    date: string,
    reservationIds: readonly string[] = [],
  ): Promise<LedgerState> {
    const [state] = await this.availability.readDays(
      storeId,
      [date],
      reservationIds,
    );
    return state;
  }
}

const judgeAt = (
  state: LedgerState,
  minute: number,
  query: Omit<Parameters<typeof judgePlacement>[2], 'nowMs' | 'channel'>,
) =>
  judgePlacement(
    state,
    toInstant(state.serviceDate, minute, state.timeZone).getTime(),
    { ...query, nowMs: Date.now(), channel: 'staff' },
  );
