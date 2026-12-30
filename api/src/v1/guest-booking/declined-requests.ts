import { Injectable } from '@nestjs/common';
import type { DeclinedEntries, DeclinedEntry } from '@shared/contracts/booking';
import type { GuestAlternatives } from '@shared/contracts/guestBooking';
import { isFullReason } from '@shared/domain/ledger/declined';
import type { LedgerReasonCode } from '@shared/domain/ledger/reasons';
import type { ReservationSource } from '@shared/domain/ledger/types';
import { Prisma } from '../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../core/business';
import type { LedgerWritten } from '../../core/ledger';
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

/**
 * お断り（dec）の後に決まった予約が、いまも登録されているか。登録を元に戻すと予約の行は deleted で残るので、
 * recovered_reservation_id の有無だけで «その後に予約できた組» に数えない。取り消された予約は、予約の件数と同じく数える
 */
export const IS_RECOVERED = Prisma.sql`EXISTS (
  SELECT 1 FROM booking.reservations made WHERE made.id = dec.recovered_reservation_id AND made.status <> 'deleted')`;

/** 同じ人が探し直している間 */
const SAME_VISIT_MS = 60 * 60_000;
const MAX_VISITORS = 5_000;
/** 日報の 1 日分の記録 */
const MAX_ENTRIES = 200;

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

  // ---- スタッフの記録（#2303）。1 組への対応を、画面が付けた ID で 1 件に数える ----

  /** 同じ対応の 2 回目は、最後の内容に置き換える。記録できなければ、ネット予約と違って失敗を返す */
  async recordByStaff(id: string, declined: DeclinedRequest): Promise<void> {
    const { storeId, serviceDate, minute, partySize } = declined;
    // 登録の返事が届かないまま «お断り» も押したときは、先に予約が入っている
    await this.transaction.db.$executeRaw`
      INSERT INTO booking.declined_requests
        (store_id, request_id, service_date, start_minute, party_size, source, reason, recovered_reservation_id)
      VALUES (${storeId}::uuid, ${id}::uuid, ${serviceDate}::date, ${minute}, ${partySize}, ${declined.source}, ${declined.reason},
        (SELECT res.id FROM booking.reservations res
          WHERE res.id = ${id}::uuid AND res.store_id = ${storeId}::uuid AND res.status <> 'deleted'))
      ON CONFLICT (store_id, request_id) WHERE request_id IS NOT NULL
      DO UPDATE SET service_date = EXCLUDED.service_date, start_minute = EXCLUDED.start_minute,
        party_size = EXCLUDED.party_size, source = EXCLUDED.source, reason = EXCLUDED.reason`;
  }

  async cancelByStaff(storeId: string, id: string): Promise<void> {
    await this.transaction.db.$executeRaw`
      DELETE FROM booking.declined_requests
      WHERE store_id = ${storeId}::uuid AND request_id = ${id}::uuid`;
  }

  /** 日報から開く、その日の記録。取り消せるもの（店舗の記録）が件数の上限で落ちないように、先に並べる */
  async entriesOf(storeId: string, date: string): Promise<DeclinedEntries> {
    const rows = await this.transaction.db.$queryRaw<
      Omit<DeclinedEntry, 'isFull'>[]
    >`
      SELECT dec.id::text AS id, dec.request_id AS "requestId", dec.start_minute AS minute, dec.party_size AS "partySize",
        dec.source, dec.reason, ${IS_RECOVERED} AS "isRecovered",
        floor(extract(epoch FROM dec.created_at) * 1000)::double precision AS "recordedMs"
      FROM booking.declined_requests dec
      WHERE dec.store_id = ${storeId}::uuid AND dec.service_date = ${date}::date
      ORDER BY dec.request_id IS NULL, dec.created_at DESC, dec.id DESC
      LIMIT ${MAX_ENTRIES + 1}`;
    return {
      items: rows
        .slice(0, MAX_ENTRIES)
        .map((row) => ({ ...row, isFull: isFullReason(row.reason) })),
      hasMore: rows.length > MAX_ENTRIES,
    };
  }

  /** 断ったあと、同じ登録画面で予約できた。台帳の変更と同じトランザクションで呼ばれる */
  async recoverByStaff(
    { storeId, patch, actor }: LedgerWritten,
    tx: Tx,
  ): Promise<[]> {
    if (actor.kind !== 'member' && actor.kind !== 'staff') return [];
    const ids = patch.flatMap((op) =>
      op.op === 'insert' && op.table === 'reservations' ? [op.row.id] : [],
    );
    if (ids.length > 0) {
      await tx.$executeRaw`
        UPDATE booking.declined_requests SET recovered_reservation_id = request_id
        WHERE store_id = ${storeId}::uuid AND request_id = ANY(${ids}::uuid[])`;
    }
    return [];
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
