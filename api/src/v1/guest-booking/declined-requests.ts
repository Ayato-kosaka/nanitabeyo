import { Injectable } from '@nestjs/common';
import type { GuestAlternatives } from '@shared/contracts/guestBooking';
import type { LedgerReasonCode } from '@shared/domain/ledger/reasons';
import type { ReservationSource } from '@shared/domain/ledger/types';
import { BusinessTransaction, type Tx } from '../../core/business';
import { AppLoggerService } from '../../core/logger/logger.service';

export type DeclinedRequest = {
  storeId: string;
  serviceDate: string;
  /** その日の 0 時からの分 */
  minute: number;
  partySize: number;
  source: ReservationSource;
  /** 客に見せる理由ではなく、台帳が断った本当の理由（満席・人手の上限・取り置き） */
  reason: LedgerReasonCode;
  alternatives: GuestAlternatives | null;
};

/** 同じ人が探し直している間 */
const SAME_VISIT_MS = 60 * 60_000;
const MAX_VISITORS = 5_000;

/**
 * #2194 断った予約の数。日・時刻・人数・理由・代わりに案内したものだけを残し、客が誰かは持たない。
 *
 * 【設計】«同じ人が何度も同じ時刻を押した» を 1 件に数え、そのあと決まった予約と結び付けるために、
 * 相手の印をこの台の中にだけ 1 時間覚える。DB に書くと、誰が断られたかの記録になってしまう。
 * 別の台に当たると 1 件多く数えることがある。
 */
@Injectable()
export class DeclinedRequests {
  private readonly visits = new Map<
    string,
    { atMs: number; ids: Map<string, bigint> }
  >();

  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly logger: AppLoggerService,
  ) {}

  /** 記録に失敗しても、客への返事は変えない */
  async record(visitor: string, declined: DeclinedRequest): Promise<void> {
    const { storeId, serviceDate, minute, partySize } = declined;
    const visit = this.visitOf(visitor);
    const key = [storeId, serviceDate, minute, partySize].join('|');
    if (visit.ids.has(key)) return;
    // 書き終わる前に同じものが来ても 2 件にしない
    visit.ids.set(key, 0n);
    try {
      const row = await this.transaction.db.declined_requests.create({
        data: {
          store_id: storeId,
          service_date: new Date(serviceDate),
          start_minute: minute,
          party_size: partySize,
          source: declined.source,
          reason: declined.reason,
          offered: offeredOf(declined.alternatives),
        },
        select: { id: true },
      });
      visit.ids.set(key, row.id);
    } catch (error) {
      this.logger.error('DeclinedRequestNotSaved', 'DeclinedRequests', {
        storeId,
        name: (error as Error).name,
      });
    }
  }

  /** 断ったあと、同じ人が別の時刻・別の店で予約できた */
  async recover(tx: Tx, visitor: string, reservationId: string): Promise<void> {
    const visit = this.visits.get(visitor);
    const ids = [...(visit?.ids.values() ?? [])].filter((id) => id > 0n);
    if (!visit || ids.length === 0) return;
    if (Date.now() - visit.atMs > SAME_VISIT_MS) return;
    await tx.declined_requests.updateMany({
      where: { id: { in: ids }, recovered_reservation_id: null },
      data: { recovered_reservation_id: reservationId },
    });
    this.visits.delete(visitor);
  }

  private visitOf(visitor: string) {
    const nowMs = Date.now();
    const known = this.visits.get(visitor);
    this.visits.delete(visitor);
    const visit =
      known && nowMs - known.atMs <= SAME_VISIT_MS
        ? { ...known, atMs: nowMs }
        : { atMs: nowMs, ids: new Map<string, bigint>() };
    // 入れ直すと並びの最後へ行くので、先頭が «いちばん長く来ていない相手»
    this.visits.set(visitor, visit);
    if (this.visits.size > MAX_VISITORS) {
      this.visits.delete(this.visits.keys().next().value!);
    }
    return visit;
  }
}

function offeredOf(alternatives: GuestAlternatives | null) {
  if (!alternatives) return [];
  const { times, days, seatTypes, stores, canWait } = alternatives;
  return [
    ...times.map(({ startMs }) => ({ kind: 'time', startMs })),
    ...days.map(({ date, startMs }) => ({ kind: 'day', date, startMs })),
    ...seatTypes.map(({ id }) => ({ kind: 'seat_type', id })),
    ...stores.map(({ key, startMs }) => ({ kind: 'store', key, startMs })),
    ...(canWait ? [{ kind: 'waitlist' }] : []),
  ];
}
