import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { PartnerEvent } from '@shared/contracts/partner';
import { BusinessTransaction, type Tx } from '../../core/business';
import { partnerWebhookSecret } from '../../core/business/secrets';
import {
  enqueueOutbox,
  LedgerWriter,
  type LedgerWritten,
  OutboxDispatcher,
  type OutboxEntry,
  type OutboxMessage,
  OutboxPermanentError,
  OutboxRegistry,
  OutboxRetryError,
} from '../../core/ledger';
import {
  configOf,
  PartnerConnections,
  type PosLink,
} from './partner-connections';
import { PartnerEvents } from './partner-events.service';
import { instantOf } from './partner-view';
import { type SendResult, WebhookSender } from './webhook-sender';

export const PARTNER_TOPIC = 'partner.event';
/** 直後に送って、だめならこの間隔で送り直す（公開の文書と同じ。合わせて 10 回） */
export const RETRY_SECONDS = [
  5, 30, 120, 600, 1800, 3600, 10_800, 21_600, 43_200,
] as const;
/** ここまでの間隔は、定期の見回りを待たずに送り直す。長いものは見回りに任せる */
const KICK_WITHIN_SECONDS = 1800;
/** これだけ届かなければ、店舗に知らせる */
const ALERT_AFTER_MS = 10 * 60_000;
/** 1 回の操作の続き（席の移動など）を 1 通にまとめる */
const GATHER_MS = 300;

type Kind = 'reservation' | 'tables' | 'ping' | 'connection';

/** #2194 台帳の変化を POS へ署名つきで知らせる。送り直し・まとめ・店舗への知らせ */
@Injectable()
export class PartnerWebhooks implements OnModuleInit {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly connections: PartnerConnections,
    private readonly events: PartnerEvents,
    private readonly sender: WebhookSender,
    private readonly writer: LedgerWriter,
    private readonly registry: OutboxRegistry,
    private readonly dispatcher: OutboxDispatcher,
  ) {}

  onModuleInit(): void {
    this.registry.plan((written, tx) => this.plan(written, tx));
    this.registry.handle(PARTNER_TOPIC, (message) => this.deliver(message));
  }

  /** 接続の状態が変わった・試しに送る */
  async request(
    tx: Tx,
    link: Pick<PosLink, 'id' | 'store_id'>,
    kind: 'ping' | 'connection',
  ): Promise<void> {
    await enqueueOutbox(tx, link.store_id, [entryOf(link.id, kind)]);
  }

  secretOf(link: PosLink): string {
    return partnerWebhookSecret(link.id, configOf(link).webhook.secretVersion);
  }

  private async plan(written: LedgerWritten, tx: Tx): Promise<OutboxEntry[]> {
    const { patch, storeId, actor } = written;
    const ids = new Set(
      patch.flatMap((op) => {
        if (op.table === 'reservations') {
          return [op.op === 'insert' ? op.row.id : op.id];
        }
        return op.table === 'reservation_tables' ? [op.reservationId] : [];
      }),
    );
    const hasTables = patch.some((op) => op.table === 'table_blocks');
    if (ids.size === 0 && !hasTables) return [];
    const link = await this.connections.find(storeId, tx);
    if (!link || !isSending(link)) return [];
    // POS が送ってきた伝票で変わった分は、その POS に送り返さない（送り返すと往復し続ける）
    if (actor.kind === 'api_key' && actor.scopes.includes('tickets:write')) {
      const own = await tx.pos_tickets.findMany({
        where: { connection_id: link.id, reservation_id: { in: [...ids] } },
        select: { reservation_id: true },
      });
      for (const row of own) ids.delete(row.reservation_id!);
    }
    const entries = [
      ...[...ids].map((id) => entryOf(link.id, 'reservation', id)),
      ...(hasTables ? [entryOf(link.id, 'tables')] : []),
    ];
    if (entries.length > 0) this.dispatcher.kickAfter(GATHER_MS + 50);
    return entries;
  }

  private async deliver(message: OutboxMessage): Promise<void> {
    const link = await this.connections.findById(message.connectionId ?? '');
    if (!link || !(isSending(link) || message.payload.kind === 'connection')) {
      return;
    }
    const { url } = configOf(link).webhook;
    if (!url) return;
    const event = await this.eventOf(link, message);
    // 送る前に消された予約
    if (!event) return;
    const result = await this.sender.send(
      url,
      this.secretOf(link),
      event.id,
      JSON.stringify(event),
    );
    if ('status' in result && result.status >= 200 && result.status < 300) {
      await this.noteSuccess(link);
      return;
    }
    await this.noteFailure(link, message, result);
    const code = 'error' in result ? result.error : `http_${result.status}`;
    const status = 'status' in result ? result.status : undefined;
    // 410 は «もう送らないでほしい»。試しの 1 通は、送り直さずに結果を画面に出す
    if (status === 410 || message.payload.kind === 'ping') {
      throw new OutboxPermanentError(code, status);
    }
    const seconds =
      RETRY_SECONDS[Math.min(message.attempt, RETRY_SECONDS.length) - 1];
    const wait = seconds * (0.8 + Math.random() * 0.4);
    if (seconds <= KICK_WITHIN_SECONDS) {
      this.dispatcher.kickAfter(wait * 1000 + 500);
    }
    throw new OutboxRetryError(code, wait, status);
  }

  private async eventOf(
    link: PosLink,
    { id, payload }: OutboxMessage,
  ): Promise<PartnerEvent | null> {
    const kind = payload.kind as Kind;
    if (kind === 'reservation') {
      const reservationId = String(payload.reservationId);
      const events = await this.events.ofReservations(link, [reservationId]);
      return events.get(reservationId) ?? null;
    }
    if (kind === 'tables') {
      return this.events.tablesChanged(link, `o${id}`, Date.now());
    }
    return {
      id: `evt_${kind}_${id}`,
      connection_id: link.id,
      type: kind === 'ping' ? 'ping' : 'connection.changed',
      occurred_at: instantOf(Date.now()),
      data: {},
    };
  }

  /** 復旧したら、待っていた通知をすぐに送り直す */
  private async noteSuccess(link: PosLink): Promise<void> {
    const { db } = this.transaction;
    await db.channel_connections.update({
      where: { id: link.id },
      data: {
        last_success_at: new Date(),
        ...(link.status === 'error'
          ? { status: 'active', last_error: null }
          : {}),
      },
      select: { id: true },
    });
    if (link.status !== 'error') return;
    await db.$executeRaw`
      UPDATE booking.outbox SET next_attempt_at = now()
      WHERE connection_id = ${link.id}::uuid AND topic = ${PARTNER_TOPIC} AND status = 'pending' AND attempts > 0`;
    this.dispatcher.kick();
  }

  private async noteFailure(
    link: PosLink,
    message: OutboxMessage,
    result: SendResult,
  ): Promise<void> {
    const code = 'error' in result ? result.error : `http_${result.status}`;
    await this.transaction.db.$executeRaw`
      UPDATE booking.channel_connections SET last_error = ${code}, last_error_at = now(), updated_at = now()
      WHERE id = ${link.id}::uuid`;
    if (message.payload.kind === 'ping') return;
    const row = await this.transaction.db.outbox.findUnique({
      where: { id: BigInt(message.id) },
      select: { created_at: true },
    });
    const isLong =
      !!row && Date.now() - row.created_at.getTime() >= ALERT_AFTER_MS;
    const isOver = 'status' in result && result.status === 410;
    if ((isLong || isOver) && link.status !== 'error') {
      await this.alert(link, code);
    }
  }

  /** 接続を «通信エラー» にし、受付箱に 1 件入れる。続けて失敗しても増やさない */
  private async alert(link: PosLink, code: string): Promise<void> {
    const seq = await this.transaction.run(async (tx) => {
      const { count } = await tx.channel_connections.updateMany({
        where: { id: link.id, status: 'active' },
        data: { status: 'error', updated_at: new Date() },
      });
      if (count === 0) return null;
      return this.writer.addInboxItem(tx, link.store_id, {
        kind: 'delivery_failed',
        payload: { code: 'pos_webhook_failed', reason: code },
      });
    });
    if (seq !== null) this.writer.announce(link.store_id, seq);
  }
}

const isSending = (link: PosLink): boolean => {
  const { url, isEnabled } = configOf(link).webhook;
  return (
    (link.status === 'active' || link.status === 'error') && isEnabled && !!url
  );
};

function entryOf(
  connectionId: string,
  kind: Kind,
  reservationId?: string,
): OutboxEntry {
  return {
    topic: PARTNER_TOPIC,
    connectionId,
    payload: { kind, ...(reservationId ? { reservationId } : {}) },
    coalesceKey: `${connectionId}:${reservationId ?? kind}`,
    ...(kind === 'reservation'
      ? { notBefore: new Date(Date.now() + GATHER_MS) }
      : {}),
  };
}
