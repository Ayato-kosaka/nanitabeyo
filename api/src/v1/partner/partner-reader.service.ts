import { Injectable } from '@nestjs/common';
import type {
  PartnerConnection,
  PartnerReservation,
  PartnerReservationList,
  PartnerReservationsQuery,
  PartnerTableList,
} from '@shared/contracts/partner';
import { activeTables, tableIdsOf } from '@shared/domain/ledger/select';
import type { LedgerState, Reservation } from '@shared/domain/ledger/types';
import type { PartnerScope } from '@shared/domain/partnerScopes';
import { toServiceTime } from '@shared/domain/serviceDate';
import { BusinessTransaction, type StoreContext } from '../../core/business';
import { LedgerReader, LedgerRepository } from '../../core/ledger';
import { type PartnerCaller, PartnerConnections } from './partner-connections';
import {
  posTablesOf,
  type ReservationExtras,
  toReservation,
  toTable,
} from './partner-view';
import { problem } from './partner.problem';

const PREPAID = ['reservation_prepay', 'reservation_deposit'];
const DEFAULT_STATUSES = ['confirmed', 'seated', 'paid'] as const;

/** #2194 POS が読むもの（接続・卓・予約）。台帳の画面と同じ LedgerReader から作る */
@Injectable()
export class PartnerReader {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly connections: PartnerConnections,
    private readonly reader: LedgerReader,
    private readonly ledger: LedgerRepository,
  ) {}

  async connection({
    store,
    link,
    scopes,
  }: PartnerCaller): Promise<PartnerConnection> {
    const { db } = this.transaction;
    const [[row], unmapped] = await Promise.all([
      // restaurants は search_path で解決する（既存の表。環境でスキーマ名が違う）
      db.$queryRaw<{ name: string }[]>`
        SELECT COALESCE(s.display_name, rest.name) AS name FROM business.stores s
        LEFT JOIN restaurants rest ON rest.id = s.restaurant_id WHERE s.id = ${store.storeId}::uuid`,
      this.connections.unmapped(link.id),
    ]);
    return {
      id: link.id,
      environment: store.isDemo ? 'test' : 'live',
      store: { id: store.storeId, name: row.name, timezone: store.timezone },
      scopes: [...scopes] as PartnerScope[],
      unmapped_pos_tables: unmapped,
      server_time: new Date().toISOString(),
    };
  }

  /** その時刻の営業日。省くと今日 */
  async serviceDateOf(
    { storeId }: Pick<StoreContext, 'storeId'>,
    ms = Date.now(),
  ): Promise<string> {
    const { timeZone, settings } = await this.ledger.readHead(
      this.transaction.db,
      storeId,
    );
    return toServiceTime(new Date(ms), timeZone, settings.dayEndHour)
      .serviceDate;
  }

  async tables(caller: PartnerCaller): Promise<PartnerTableList> {
    const [{ state }, tableMap] = await Promise.all([
      this.today(caller),
      this.connections.tableMap(caller.link.id),
    ]);
    const nowMs = Date.now();
    const posTables = posTablesOf(tableMap);
    return {
      data: activeTables(state).map((table) =>
        toTable(state, table, caller.config, posTables, nowMs),
      ),
    };
  }

  async reservations(
    caller: PartnerCaller,
    query: PartnerReservationsQuery,
  ): Promise<PartnerReservationList> {
    const { store, link } = caller;
    const date = query.service_date ?? (await this.serviceDateOf(store));
    const [{ state }, tableMap] = await Promise.all([
      this.reader.snapshot(store.storeId, date, store.permissions),
      this.connections.tableMap(link.id),
    ]);
    const statuses: readonly string[] = query.status ?? DEFAULT_STATUSES;
    const tableId = query.pos_table_id ? tableMap[query.pos_table_id] : null;
    if (query.pos_table_id && !tableId) return { data: [], next_cursor: null };
    const after = query.cursor ? readCursor(query.cursor) : null;
    const rows = Object.values(state.reservations)
      .filter(
        (r) =>
          r.serviceDate === date &&
          statuses.includes(r.status) &&
          (!tableId || tableIdsOf(state, r.id).includes(tableId)) &&
          (!query.q || matches(r, query.q, caller)),
      )
      .sort(inOrder)
      .filter((r) => !after || inOrder(r, after) > 0);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      data: await this.fromState(caller, state, page, tableMap),
      next_cursor:
        rows.length > page.length && last
          ? Buffer.from(`${last.startMs}|${last.id}`).toString('base64url')
          : null,
    };
  }

  /** 見つからなければ null。消した予約・他店の予約も «無い» */
  async find(
    caller: PartnerCaller,
    id: string,
  ): Promise<PartnerReservation | null> {
    const { store, link } = caller;
    const { db } = this.transaction;
    const [[row], tableMap, extras] = await Promise.all([
      this.reader.reservations(db, store.storeId, [id], store.permissions),
      this.connections.tableMap(link.id),
      this.extrasOf(link.id, [id]),
    ]);
    if (!row || row.reservation.status === 'deleted') return null;
    const names = await db.tables.findMany({
      where: { id: { in: row.seats.map((seat) => seat.tableId) } },
      select: { id: true, name: true },
      orderBy: { sort_order: 'asc' },
    });
    return toReservation(
      row.reservation,
      { tables: names, courses: row.courses },
      caller,
      posTablesOf(tableMap),
      extras(id),
    );
  }

  async reservation(
    caller: PartnerCaller,
    id: string,
  ): Promise<PartnerReservation> {
    const found = await this.find(caller, id);
    if (!found) throw problem('not_found');
    return found;
  }

  async today(caller: Pick<PartnerCaller, 'store'>) {
    const { store } = caller;
    return this.reader.snapshot(
      store.storeId,
      await this.serviceDateOf(store),
      store.permissions,
    );
  }

  private async fromState(
    caller: PartnerCaller,
    state: LedgerState,
    rows: readonly Reservation[],
    tableMap: Awaited<ReturnType<PartnerConnections['tableMap']>>,
  ): Promise<PartnerReservation[]> {
    const posTables = posTablesOf(tableMap);
    const extras = await this.extrasOf(
      caller.link.id,
      rows.map((r) => r.id),
    );
    return rows.map((r) =>
      toReservation(
        r,
        {
          tables: tableIdsOf(state, r.id).flatMap(
            (id) => state.tables[id] ?? [],
          ),
          courses: state.courseLines[r.id] ?? [],
        },
        caller,
        posTables,
        extras(r.id),
      ),
    );
  }

  /** 受け取り済みの前払いと、結び付いている伝票 */
  private async extrasOf(
    connectionId: string,
    ids: string[],
  ): Promise<(id: string) => ReservationExtras> {
    const { db } = this.transaction;
    const [payments, tickets] = await Promise.all([
      db.payments.findMany({
        where: {
          ref_id: { in: ids },
          purpose: { in: PREPAID },
          captured_minor: { gt: 0 },
        },
        select: {
          ref_id: true,
          captured_minor: true,
          refunded_minor: true,
          currency: true,
        },
      }),
      db.pos_tickets.findMany({
        where: {
          connection_id: connectionId,
          reservation_id: { in: ids },
          status: { not: 'void' },
        },
        select: { reservation_id: true, external_id: true },
        orderBy: { opened_at: 'asc' },
      }),
    ]);
    return (id) => {
      const paid = payments.filter((row) => row.ref_id === id);
      const amount = paid.reduce(
        (sum, row) => sum + Number(row.captured_minor - row.refunded_minor),
        0,
      );
      return {
        prepaid: amount > 0 ? { amount, currency: paid[0].currency } : null,
        ticketIds: tickets
          .filter((row) => row.reservation_id === id)
          .map((row) => row.external_id),
      };
    };
  }
}

type Position = Pick<Reservation, 'startMs' | 'id'>;
const inOrder = (a: Position, b: Position) =>
  a.startMs - b.startMs || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function readCursor(cursor: string): Position {
  const [start, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const startMs = Number(start);
  if (!id || !Number.isFinite(startMs)) {
    throw problem('validation_failed', {
      errors: [{ pointer: '/cursor', message: 'invalid cursor' }],
    });
  }
  return { startMs, id };
}

function matches(
  r: Reservation,
  q: string,
  { config }: PartnerCaller,
): boolean {
  const word = q.normalize('NFKC').toLowerCase();
  return (
    r.code.toLowerCase() === word ||
    (config.guest.showsName &&
      !!r.guestName?.normalize('NFKC').toLowerCase().includes(word)) ||
    (/^\d{4}$/.test(word) && !!r.guestPhoneE164?.endsWith(word))
  );
}
