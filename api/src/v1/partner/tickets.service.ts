import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  PartnerTicketInput,
  PartnerTicketResult,
} from '@shared/contracts/partner';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import type { LedgerState } from '@shared/domain/ledger/types';
import {
  applyTicket,
  type SentState,
  type StoredTicket,
  type TicketResult,
  type TicketReview,
  type TicketState,
} from '@shared/domain/partnerTicket';
import type { ReservationAction } from '@shared/domain/reservationStatus';
import type { Prisma, pos_tickets } from '../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../core/business';
import { newHumanCode } from '../../core/business/secrets';
import { LedgerWriter } from '../../core/ledger';
import {
  operatorName,
  type PartnerCaller,
  PartnerConnections,
  posNameOf,
  type TableMap,
} from './partner-connections';
import { PartnerReader } from './partner-reader.service';
import { nextReservation, toSummary } from './partner-view';
import { problem } from './partner.problem';

type Applied = Extract<TicketResult, { ticket: StoredTicket }>;
/** 台帳の記録に残す、代表の操作。実際に当てるのは applyTicket が決めた全部 */
const ACTION_OF: Readonly<Record<TicketState['status'], ReservationAction>> = {
  open: 'seat',
  paid: 'pay',
  closed: 'leave',
  void: 'undo_seat',
};

/**
 * #2194 POS の伝票を台帳に反映する。規則は shared/domain/partnerTicket。
 *
 * 【設計】予約の行をここで直接書かない。店の行のロック・履歴・番号・ほかの連携への通知を、
 * 画面からの操作とまったく同じに通すため、LedgerWriter に判定だけを渡す。
 * 届いた伝票は、台帳の都合で断らない（POS の会計が止まる）。当てられなければ受付箱に入れて 200 で返す。
 */
@Injectable()
export class TicketsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly connections: PartnerConnections,
    private readonly reader: PartnerReader,
    private readonly writer: LedgerWriter,
  ) {}

  async put(
    caller: PartnerCaller,
    ticketId: string,
    input: PartnerTicketInput,
  ): Promise<PartnerTicketResult> {
    const { store, link } = caller;
    const { storeId } = store;
    const incoming = toTicketState(input);
    const [tableMap, target] = await Promise.all([
      this.connections.tableMap(link.id),
      this.targetOf(caller, ticketId, incoming),
    ]);
    const walkIn = { id: randomUUID(), code: newHumanCode(6) };
    const command: LedgerCommand = target
      ? {
          type: 'reservation.action',
          id: target.id,
          action: ACTION_OF[incoming.status],
        }
      : {
          type: 'walk_in.seat',
          ...walkIn,
          partySize: incoming.partySize ?? 1,
          tableIds: null,
        };
    let applied: Applied | null = null;
    let quiet: 'stale' | 'duplicate' | null = null;
    const written = await this.writer.write({
      storeId,
      // 何度届いても同じかは、伝票の番号で見分ける（番号は店の行のロックの中で読む）
      mutationId: randomUUID(),
      serviceDate:
        target?.serviceDate ??
        (await this.reader.serviceDateOf(
          store,
          incoming.openedMs ?? incoming.occurredMs,
        )),
      command,
      channel: 'staff',
      occurredMs: incoming.occurredMs,
      actor: {
        kind: 'api_key',
        apiKeyId: caller.apiKeyId,
        name: operatorName(posNameOf(link), input.actor?.name),
        scopes: caller.scopes,
      },
      judge: async (tx, state, ctx) => {
        // 店の行の待ちでやり直しになると、もう一度ここへ来る
        applied = null;
        quiet = null;
        const code = await this.freeCode(tx, storeId, walkIn.code);
        const result = applyTicket(
          state,
          toStored(await this.stored(tx, link.id, ticketId)),
          incoming,
          {
            tableMap,
            linked: await this.siblings(tx, link.id, ticketId, state),
            window: caller.config.linking,
          },
          ctx,
          { id: walkIn.id, code },
        );
        if (result.outcome === 'sequence_conflict') {
          throw problem('sequence_conflict');
        }
        if (!('ticket' in result)) {
          quiet = result.outcome;
          return unchanged(state);
        }
        applied = result;
        return { outcome: 'applied', code: 'ok', decision: result.decision };
      },
      alongside: async (tx) => {
        if (!applied) return;
        await this.save(
          tx,
          caller,
          ticketId,
          input,
          incoming,
          tableMap,
          applied,
        );
      },
    });

    if (written.outcome === 'rejected') {
      await this.reportRefused(storeId, target?.id ?? null, incoming);
      return this.answer(caller, 'needs_review', ['not_applied'], {
        reservationId: target?.id ?? null,
        tableIds: mapped(incoming, tableMap),
      });
    }
    const done = applied as Applied | null;
    const reservationId =
      done?.ticket.reservationId ??
      (await this.stored(this.transaction.db, link.id, ticketId))
        ?.reservation_id ??
      null;
    return this.answer(
      caller,
      quiet ?? done?.outcome ?? 'applied',
      done?.reviews ?? [],
      { reservationId, tableIds: mapped(incoming, tableMap) },
    );
  }

  private async answer(
    caller: PartnerCaller,
    outcome: PartnerTicketResult['outcome'],
    reviews: readonly TicketReview[],
    at: { reservationId: string | null; tableIds: readonly string[] },
  ): Promise<PartnerTicketResult> {
    const [reservation, { state }] = await Promise.all([
      at.reservationId ? this.reader.find(caller, at.reservationId) : null,
      this.reader.today(caller),
    ]);
    const tableIds = reservation?.tables.map((table) => table.id) ?? [];
    const next = nextReservation(
      state,
      tableIds.length > 0 ? tableIds : at.tableIds,
      caller.config,
      Date.now(),
      at.reservationId ?? undefined,
    );
    return {
      outcome,
      reviews: [...reviews],
      reservation,
      next_reservation: next && toSummary(next, caller.config),
    };
  }

  /** 結び付いている（または POS が選んだ）予約。別の営業日の予約も台帳に読み込むために先に引く */
  private async targetOf(
    { store, link }: PartnerCaller,
    ticketId: string,
    incoming: TicketState,
  ): Promise<{ id: string; serviceDate: string } | null> {
    const { db } = this.transaction;
    const stored = await this.stored(db, link.id, ticketId);
    const id = incoming.reservationId ?? stored?.reservation_id;
    if (!id) return null;
    const row = await db.reservations.findFirst({
      where: { id, store_id: store.storeId },
      select: { id: true, service_date: true },
    });
    return row
      ? { id: row.id, serviceDate: row.service_date.toISOString().slice(0, 10) }
      : null;
  }

  private stored(tx: Tx, connectionId: string, ticketId: string) {
    return tx.pos_tickets.findUnique({
      where: {
        connection_id_external_id: {
          connection_id: connectionId,
          external_id: ticketId,
        },
      },
    });
  }

  /** 同じ予約に結び付いた、ほかの伝票 */
  private async siblings(
    tx: Tx,
    connectionId: string,
    ticketId: string,
    state: LedgerState,
  ): Promise<Record<string, SentState[]>> {
    const rows = await tx.pos_tickets.findMany({
      where: {
        connection_id: connectionId,
        external_id: { not: ticketId },
        reservation_id: { in: Object.keys(state.reservations) },
      },
      select: { reservation_id: true, last_state: true },
      orderBy: { opened_at: 'asc' },
    });
    const linked: Record<string, SentState[]> = {};
    for (const row of rows) {
      (linked[row.reservation_id!] ??= []).push(
        row.last_state as unknown as SentState,
      );
    }
    return linked;
  }

  private async freeCode(
    tx: Tx,
    storeId: string,
    first: string,
  ): Promise<string> {
    let code = first;
    while (
      (await tx.reservations.count({ where: { store_id: storeId, code } })) > 0
    ) {
      code = newHumanCode(6);
    }
    return code;
  }

  private async save(
    tx: Tx,
    { store, link }: PartnerCaller,
    ticketId: string,
    input: PartnerTicketInput,
    incoming: TicketState,
    tableMap: TableMap,
    { ticket, outcome }: Applied,
  ): Promise<void> {
    const occurred = new Date(incoming.occurredMs);
    const isOver = incoming.status === 'closed' || incoming.status === 'void';
    const reservation = ticket.reservationId
      ? await tx.reservations.findUnique({
          where: { id: ticket.reservationId },
          select: { source: true },
        })
      : null;
    const state = {
      reservation_id: reservation ? ticket.reservationId : null,
      match_status: !reservation
        ? 'unmatched'
        : outcome === 'needs_review'
          ? 'needs_review'
          : reservation.source === 'pos' || reservation.source === 'walk_in'
            ? 'walk_in'
            : ticket.lastState.reservationId
              ? 'manual'
              : 'auto',
      table_ids: mapped(incoming, tableMap),
      status: incoming.status,
      last_sequence: BigInt(ticket.lastSequence),
      last_hash: ticket.lastHash,
      last_state: ticket.lastState as Prisma.InputJsonObject,
      ...(ticket.lastState.partySize
        ? { party_size: ticket.lastState.partySize }
        : {}),
      ...(typeof ticket.lastState.totalAmount === 'number'
        ? { total_amount: BigInt(ticket.lastState.totalAmount) }
        : {}),
      ...(input.checks
        ? {
            checks: input.checks as unknown as Prisma.InputJsonArray,
            ...(currencyOf(input) ? { currency: currencyOf(input) } : {}),
          }
        : {}),
      // 閉じる通知では、会計の時刻を上書きしない
      ...(incoming.status === 'closed'
        ? {}
        : { paid_at: incoming.status === 'paid' ? occurred : null }),
      closed_at: isOver ? occurred : null,
    };
    await tx.pos_tickets.upsert({
      where: {
        connection_id_external_id: {
          connection_id: link.id,
          external_id: ticketId,
        },
      },
      create: {
        store_id: store.storeId,
        connection_id: link.id,
        external_id: ticketId,
        opened_at: new Date(incoming.openedMs ?? incoming.occurredMs),
        ...state,
      },
      update: { ...state, updated_at: new Date() },
      select: { id: true },
    });
  }

  /** DB の制約に当たって当てられなかった。店舗が気づけるように受付箱に入れる */
  private async reportRefused(
    storeId: string,
    reservationId: string | null,
    incoming: TicketState,
  ): Promise<void> {
    const seq = await this.transaction.run((tx) =>
      this.writer.addInboxItem(tx, storeId, {
        kind: 'pos_match',
        reservationId,
        payload: {
          code: 'not_applied',
          reviews: ['not_applied'],
          posTableIds: [...incoming.posTableIds],
        },
      }),
    );
    this.writer.announce(storeId, seq);
  }
}

const unchanged = (state: LedgerState) => ({
  outcome: 'applied' as const,
  code: 'ok' as const,
  decision: { ok: true as const, state, patch: [], events: [], warnings: [] },
});

const mapped = ({ posTableIds }: TicketState, tableMap: TableMap): string[] => [
  ...new Set(posTableIds.flatMap((id) => tableMap[id] ?? [])),
];

function toStored(row: pos_tickets | null): StoredTicket | null {
  if (!row?.last_hash) return null;
  return {
    lastSequence: Number(row.last_sequence),
    lastHash: row.last_hash,
    lastState: row.last_state as unknown as SentState,
    reservationId: row.reservation_id,
  };
}

const currencyOf = ({ checks }: PartnerTicketInput): string | undefined =>
  checks?.find((check) => check.total)?.total?.currency;

/** 会計額は、取り消した会計を除いた合計。額の無い会計が混ざるときは «分からない» のまま */
function totalOf({ checks }: PartnerTicketInput): number | undefined {
  const live = checks?.filter((check) => check.status !== 'void') ?? [];
  if (live.length === 0 || live.some((check) => !check.total)) return undefined;
  if (new Set(live.map((check) => check.total!.currency)).size > 1) {
    return undefined;
  }
  return live.reduce((sum, check) => sum + check.total!.amount, 0);
}

function toTicketState(input: PartnerTicketInput): TicketState {
  return {
    sequence: input.sequence,
    occurredMs: Date.parse(input.occurred_at),
    openedMs: input.opened_at ? Date.parse(input.opened_at) : null,
    status: input.status,
    posTableIds: input.pos_table_ids,
    partySize: input.party_size,
    reservationId: input.reservation_id,
    totalAmount: totalOf(input),
  };
}
