import { Injectable } from '@nestjs/common';
import type {
  PartnerEvent,
  PartnerEventList,
  PartnerEventsQuery,
  PartnerReservationStatus,
} from '@shared/contracts/partner';
import { BusinessTransaction } from '../../core/business';
import { LedgerRepository } from '../../core/ledger';
import {
  type PartnerCaller,
  PartnerConnections,
  type PosLink,
} from './partner-connections';
import { instantOf } from './partner-view';
import { problem } from './partner.problem';

const PAGE = 500;
const compact = (id: string) => id.replaceAll('-', '');

/** #2194 予約と卓の変化を外へ伝える形にする。Webhook と GET /events が同じ物を返す */
@Injectable()
export class PartnerEvents {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly connections: PartnerConnections,
    private readonly ledger: LedgerRepository,
  ) {}

  /**
   * 予約の «いまの姿» の知らせ。お客様の名前と電話番号は入れない。
   *
   * 【設計】ID は予約と版から決まる。同じ変化を Webhook と GET /events の両方で受け取っても、
   * 相手は webhook-id だけで 2 度目を捨てられる。送り直す間に予約がまた変わっていれば、
   * 中身と一緒に ID も新しくなる
   */
  async ofReservations(
    link: Pick<PosLink, 'id' | 'store_id'>,
    ids: string[],
  ): Promise<Map<string, PartnerEvent>> {
    const { db } = this.transaction;
    const [rows, tableMap, tickets] = await Promise.all([
      db.reservations.findMany({
        where: {
          store_id: link.store_id,
          id: { in: ids },
          status: { not: 'deleted' },
        },
        select: {
          id: true,
          lock_no: true,
          status: true,
          start_at: true,
          party_size: true,
          updated_at: true,
          reservation_tables: { select: { table_id: true } },
        },
      }),
      this.connections.tableMap(link.id),
      db.pos_tickets.findMany({
        where: {
          connection_id: link.id,
          reservation_id: { in: ids },
          status: { not: 'void' },
        },
        select: { reservation_id: true, external_id: true },
      }),
    ]);
    const posTables = Object.entries(tableMap);
    return new Map(
      rows.map((row) => {
        const own = new Set(
          row.reservation_tables.map((seat) => seat.table_id),
        );
        const event: PartnerEvent = {
          id: `evt_${compact(row.id)}_${row.lock_no}`,
          connection_id: link.id,
          type: 'reservation.changed',
          occurred_at: instantOf(row.updated_at.getTime()),
          data: {
            reservation_id: row.id,
            version: row.lock_no,
            status: row.status as PartnerReservationStatus,
            starts_at: instantOf(row.start_at.getTime()),
            party_size: row.party_size,
            pos_table_ids: posTables.flatMap(([posId, tableId]) =>
              tableId && own.has(tableId) ? [posId] : [],
            ),
            pos_ticket_ids: tickets
              .filter((ticket) => ticket.reservation_id === row.id)
              .map((ticket) => ticket.external_id),
          },
        };
        return [row.id, event];
      }),
    );
  }

  tablesChanged(
    link: Pick<PosLink, 'id'>,
    seq: number | string,
    ms: number,
  ): PartnerEvent {
    return {
      id: `evt_${compact(link.id)}_tables_${seq}`,
      connection_id: link.id,
      type: 'tables.changed',
      occurred_at: instantOf(ms),
      data: {},
    };
  }

  /** 通知が届かなかった間の変化を、順番に取り直す */
  async list(
    { link, store }: PartnerCaller,
    { after, limit }: PartnerEventsQuery,
  ): Promise<PartnerEventList> {
    const { db } = this.transaction;
    const { storeId } = store;
    const current = await this.ledger.readSeq(db, storeId);
    if (after === undefined) {
      return { data: [], next_cursor: String(current), has_more: false };
    }
    const since = Number(after);
    if (!/^\d+$/.test(after) || since > current)
      throw problem('cursor_expired');
    if (since === current) {
      return { data: [], next_cursor: after, has_more: false };
    }
    const log = await this.ledger.readChangeLog(db, storeId, since, PAGE);
    // 古い記録は消える。抜けたまま続きを返すと、相手は取りこぼしに気づけない
    if (log.length === 0 || log[0].seq !== since + 1) {
      throw problem('cursor_expired');
    }
    // 同じ物が何度も変わっていれば、最後の位置に 1 件だけ
    const last = new Map<
      string,
      { seq: number; reservationId: string | null }
    >();
    for (const { seq, entity, entityId } of log) {
      const isReservation = entity === 'reservation';
      if (!isReservation && entity !== 'table' && entity !== 'table_block') {
        continue;
      }
      const key = isReservation ? entityId : 'tables';
      last.delete(key);
      last.set(key, { seq, reservationId: isReservation ? entityId : null });
    }
    const all = [...last.values()];
    const page = all.slice(0, limit);
    const events = await this.ofReservations(
      link,
      page.flatMap((item) => item.reservationId ?? []),
    );
    const isCut = all.length > page.length;
    const next = isCut ? page[page.length - 1].seq : log[log.length - 1].seq;
    return {
      data: page.flatMap((item) =>
        item.reservationId
          ? (events.get(item.reservationId) ?? [])
          : this.tablesChanged(link, item.seq, Date.now()),
      ),
      next_cursor: String(next),
      has_more: next < current,
    };
  }
}
