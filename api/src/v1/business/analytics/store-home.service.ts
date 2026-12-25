import { Injectable } from '@nestjs/common';
import type { HomeChange, HomeInput, StoreHome } from '@shared/contracts/home';
import { spanBefore, weekEnding } from '@shared/domain/analytics';
import type {
  LedgerEvent,
  ReservationSource,
} from '@shared/domain/ledger/types';
import { addDays } from '@shared/domain/serviceDate';
import { Prisma } from '../../../../../shared/prisma/client';
import { BusinessTransaction, type StoreContext } from '../../../core/business';
import { hideFromChanges, LedgerRepository } from '../../../core/ledger';
import { DiscoveryReportService } from './discovery-report.service';
import { MetricsRollup } from './metrics-rollup.service';
import { dateSql, readStoreDay } from './store-day';
import { readUpcoming } from './upcoming';

const { sql } = Prisma;
const MAX_CHANGES = 8;
/** 店舗全体の履歴を探す範囲。過ぎた予約の会計などは、変更の履歴としては読まない */
const RECENT_DAYS = 7;
/** 読む変更。会計・退店・席の微調整は、台帳を見れば分かる */
const KINDS: LedgerEvent['kind'][] = [
  'created',
  'submitted',
  'confirmed',
  'declined',
  'changed',
  'seated',
  'cancelled',
  'no_show',
  'restored',
  'table_unassigned',
];

type ChangeRow = {
  id: string;
  kind: LedgerEvent['kind'];
  actorKind: LedgerEvent['actor']['kind'];
  actorName: string | null;
  occurredMs: number;
  changes: LedgerEvent['changes'];
  reservationId: string;
  serviceDate: string;
  startMs: number;
  partySize: number;
  guestName: string | null;
  source: ReservationSource;
  sourceMedia: string | null;
};

/** #2242 ホームのうち、その日の台帳の写しに入っていない値 */
@Injectable()
export class StoreHomeService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
    private readonly metrics: MetricsRollup,
    private readonly discoveries: DiscoveryReportService,
  ) {}

  async read(store: StoreContext, { date }: HomeInput): Promise<StoreHome> {
    const { db } = this.transaction;
    const nowMs = Date.now();
    const day = await readStoreDay(db, store, nowMs);
    const [upcoming, discovery, changes] = await Promise.all([
      readUpcoming(db, this.ledger, store.storeId, day, nowMs),
      this.discovery(store, day.today),
      this.changes(store, day.today, date),
    ]);
    return { today: day.today, upcoming, discovery, changes, generatedMs: nowMs };
  }

  /** 昨日までの 7 日。今日の分は途中なので、前の 7 日と比べられない */
  private async discovery(
    store: StoreContext,
    today: string,
  ): Promise<StoreHome['discovery']> {
    const { restaurantId } = store;
    if (restaurantId === null || !store.permissions.has('analytics:read')) {
      return null;
    }
    await this.metrics.refreshQuietly(store);
    const span = weekEnding(addDays(today, -1));
    const [current, previous] = await Promise.all([
      this.discoveries.counts(restaurantId, span),
      this.discoveries.counts(restaurantId, spanBefore(span)),
    ]);
    const sum = (rows: readonly { impressions: number }[]) =>
      rows.reduce((total, { impressions }) => total + impressions, 0);
    return {
      impressions: sum(current.days),
      pageViews: current.days.reduce((total, row) => total + row.pageViews, 0),
      previousImpressions: previous.isComplete ? sum(previous.days) : null,
      days: current.days.map(({ impressions }) => impressions),
    };
  }

  /**
   * 予約の変更の履歴。新しい順。
   *
   * 【設計】履歴の表には «店舗ごとの新しい順» の索引が無いので、対象の予約を営業日で絞ってから、
   * 予約ごとの索引（reservation_id, id）で引く。自動の配席は、予約の変更として数えない。
   */
  private async changes(
    store: StoreContext,
    today: string,
    date: string | undefined,
  ): Promise<HomeChange[]> {
    const onDate =
      date === undefined || date === today
        ? sql`res.service_date >= ${dateSql(addDays(today, -RECENT_DAYS))}`
        : sql`res.service_date = ${dateSql(date)}`;
    const rows = await this.transaction.db.$queryRaw<ChangeRow[]>`
      SELECT evt.id::text AS id, evt.kind, evt.actor_kind AS "actorKind", evt.actor_name AS "actorName",
        (extract(epoch FROM evt.occurred_at) * 1000)::double precision AS "occurredMs",
        evt.changes - 'row' AS changes, res.id AS "reservationId", res.service_date::text AS "serviceDate",
        (extract(epoch FROM res.start_at) * 1000)::double precision AS "startMs",
        res.party_size::int AS "partySize", res.guest_name AS "guestName", res.source, res.source_media AS "sourceMedia"
      FROM booking.reservations res
      CROSS JOIN LATERAL (
        SELECT * FROM (
          SELECT DISTINCT ON (COALESCE(one.batch_id::text, one.id::text)) one.* FROM booking.reservation_events one
          WHERE one.reservation_id = res.id AND one.kind = ANY(${KINDS}::text[])
            AND one.actor_kind NOT IN ('auto_assign', 'system')
          ORDER BY COALESCE(one.batch_id::text, one.id::text), one.id
        ) own ORDER BY own.occurred_at DESC LIMIT ${MAX_CHANGES}::int
      ) evt
      WHERE res.store_id = ${store.storeId}::uuid AND ${onDate} AND res.status NOT IN ('hold', 'deleted')
      ORDER BY evt.occurred_at DESC, evt.id DESC LIMIT ${MAX_CHANGES}::int`;
    const canReadGuest = store.permissions.has('guest:read');
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind,
      actor: { kind: row.actorKind, name: row.actorName },
      occurredMs: row.occurredMs,
      changes: hideFromChanges(row.changes, store.permissions),
      reservation: {
        id: row.reservationId,
        serviceDate: row.serviceDate,
        startMs: row.startMs,
        partySize: row.partySize,
        guestName: canReadGuest ? row.guestName : null,
        source: row.source,
        sourceMedia: row.sourceMedia,
      },
    }));
  }
}
