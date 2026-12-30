import { Injectable } from '@nestjs/common';
import type { Groups } from '@shared/contracts/analytics';
import type { Span } from '@shared/domain/analytics';
import { BusinessTransaction } from '../../../core/business';
import { BOOKED, inSpan } from './report-queries';

export type MovedDay = Groups & { date: string; confirmed: number };

/**
 * #2303 ほかの予約の席を移して受けた組を、来店日ごとに数える。
 *
 * 【設計】予約の変更の履歴から数える。予約を受けた操作（その予約の最初の履歴と同じ batch_id）の中で、
 * ほかの予約の卓が変わっていれば 1 組とする。配席の実行の記録（assignment_runs）には、
 * 予約を受けずに席だけを整えたものも入るので使わない。予約を受ける前に手で席を移したものは、別の操作なので入らない
 */
@Injectable()
export class MovedSeats {
  constructor(private readonly transaction: BusinessTransaction) {}

  read(storeId: string, span: Span): Promise<MovedDay[]> {
    return this.transaction.db.$queryRaw<MovedDay[]>`
      WITH accepted AS (
        SELECT res.service_date AS day, res.party_size AS people, bool_or(mov.actor_kind <> 'auto_assign') AS is_confirmed
        FROM booking.reservations res
        CROSS JOIN LATERAL (
          SELECT evt.batch_id FROM booking.reservation_events evt
          WHERE evt.reservation_id = res.id ORDER BY evt.id LIMIT 1
        ) made
        JOIN booking.reservation_events mov ON mov.store_id = res.store_id AND mov.batch_id = made.batch_id
          AND mov.kind = 'table_moved' AND mov.reservation_id <> res.id
        WHERE ${inSpan(storeId, span)} AND ${BOOKED} GROUP BY res.id
      )
      SELECT day::text AS date, count(*)::int AS groups, sum(people)::int AS people,
        (count(*) FILTER (WHERE is_confirmed))::int AS confirmed
      FROM accepted GROUP BY day ORDER BY day`;
  }
}
