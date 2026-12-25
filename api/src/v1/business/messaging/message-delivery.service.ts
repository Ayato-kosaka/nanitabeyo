import { randomUUID } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { MessageError } from '@shared/contracts/messaging';
import {
  chooseChannel,
  maskRecipient,
  type MessageKind,
  messageLanguageOf,
} from '@shared/domain/messaging';
import { isNoticeOver } from '@shared/domain/ledger/settled';
import type { ReservationStatus } from '@shared/domain/reservationStatus';
import type { messages } from '../../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../../core/business';
import {
  enqueueOutbox,
  LedgerWriter,
  type LedgerWritten,
  OutboxDispatcher,
  type OutboxEntry,
  type OutboxMessage,
  OutboxRegistry,
} from '../../../core/ledger';
import { env } from '../../../core/config/env';
import { queueGuestNotice } from '../../guest-notices/notice-outbox';
import {
  digestOf,
  isOurGuest,
  type LastMessage,
  nextKind,
  STATE_KINDS,
} from './message-choice';
import {
  type Contact,
  MessageComposer,
  type MessageSubject,
  readContents,
} from './message-composer';
import { MessageRefused, MessageSender } from './message-sender';

const SYNC = 'message.sync';
const WAITING = 'message.waiting';
const SEND = 'message.send';
/** 支払いの担当が積む */
const PAYMENT_KINDS = ['payment_request', 'fee_charged'] as const;
type PaymentKind = (typeof PAYMENT_KINDS)[number];
/** 店の人の操作は、この時間だけ待ってから送る。«元に戻す» と続けての直しを、客に見せない */
export const STAFF_DELAY_MS = 60_000;
/** 30 秒から倍々で 6 回 = 約 15 分。それより遅い «予約が変わりました» は、店が電話したほうが早い */
const MAX_ATTEMPTS = 6;
/** 届かないと、客が来てしまう・席が空いたまま待つ。店の人に電話してもらう */
const MUST_REACH: readonly MessageKind[] = [
  'cancelled',
  'request_declined',
  'changed',
  'waitlist_open',
  'payment_request',
];

export type QueuedMessage = {
  storeId: string;
  kind: MessageKind;
  reservationId?: string;
  waitlistId?: string;
  /** 支払いのお願い・キャンセル料のときの、支払いの行 */
  paymentId?: string;
  contact: Contact;
  language: string | null;
  /** 同じ鍵では 1 通だけ */
  dedupeKey: string;
};

/**
 * #2194 予約の動きを客に知らせる。
 *
 * 【設計】3 段に分ける。台帳の変更は «この予約を見直す» だけを積み（何通に当たるかを考えない）、
 * 見直しで 1 通を決めて記録し、送信がそれを届ける。途中で落ちても、記録のある 1 通だけがやり直される。
 */
@Injectable()
export class MessageDeliveryService implements OnModuleInit {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly composer: MessageComposer,
    private readonly sender: MessageSender,
    private readonly writer: LedgerWriter,
    private readonly outbox: OutboxRegistry,
    private readonly dispatcher: OutboxDispatcher,
  ) {}

  onModuleInit(): void {
    this.outbox.plan((written) => {
      const entries = planMessages(written, Date.now());
      this.kickLater(entries);
      return entries;
    });
    this.outbox.handle(SYNC, ({ payload }) =>
      this.sync(String(payload.reservationId)),
    );
    this.outbox.handle(WAITING, ({ payload }) =>
      this.notifyWaiting(String(payload.waitlistId), Number(payload.offerMs)),
    );
    for (const kind of PAYMENT_KINDS) {
      this.outbox.handle(`message.${kind}`, ({ payload }) =>
        this.tellPayment(kind, String(payload.paymentId)),
      );
    }
    this.outbox.handle(SEND, (message) => this.send(message));
  }

  /**
   * 1 通を記録して、送るように積む。同じ鍵の 2 回目は null。
   * 宛先が無いときも «送っていない» と記録する（送ったと思い込まないように）
   */
  async queue(tx: Tx, input: QueuedMessage): Promise<string | null> {
    const id = randomUUID();
    const target = chooseChannel(input.contact);
    const { count } = await tx.messages.createMany({
      data: {
        id,
        store_id: input.storeId,
        reservation_id: input.reservationId ?? null,
        waitlist_id: input.waitlistId ?? null,
        kind: input.kind,
        channel: target?.channel ?? 'sms',
        language: messageLanguageOf(input.language),
        recipient_masked: target && maskRecipient(target.channel, target.to),
        dedupe_key: input.dedupeKey,
        status: target ? 'queued' : 'skipped',
        error_code: target ? null : ('no_contact' satisfies MessageError),
      },
      skipDuplicates: true,
    });
    if (count === 0) return null;
    await queueGuestNotice(tx, { ...input, id });
    if (target) {
      await enqueueOutbox(tx, input.storeId, [
        {
          topic: SEND,
          payload: {
            messageId: id,
            ...(input.paymentId ? { paymentId: input.paymentId } : {}),
          },
        },
      ]);
    }
    return id;
  }

  /** この予約について、客がまだ知らないことがあれば 1 通送る */
  private async sync(reservationId: string): Promise<void> {
    const queued = await this.transaction.run(async (tx) => {
      const row = await readContents(tx, reservationId);
      if (!row) return null;
      const { last, count } = await this.readLast(tx, reservationId);
      const kind = nextKind(row, last, Date.now());
      if (!kind) return null;
      const contact = {
        email: row.guest_email,
        phoneE164: row.guest_phone_e164,
      };
      const id = await this.queue(tx, {
        storeId: row.store_id,
        kind,
        reservationId,
        contact,
        language: row.guest_language,
        dedupeKey: `state:${reservationId}:${count}:${kind}:${digestOf(row)}`,
      });
      return id && { id, kind, storeId: row.store_id, contact };
    });
    if (!queued) return;
    if (chooseChannel(queued.contact)) this.dispatcher.kick();
    // 店が電話で聞いた変更・取り消しは、本人が知っている。店から断るときだけ知らせる
    else if (queued.kind === 'request_declined') {
      await this.askToCall(queued.storeId, queued.id, 'no_contact');
    }
  }

  private async notifyWaiting(
    waitlistId: string,
    offerMs: number,
  ): Promise<void> {
    const queued = await this.transaction.run(async (tx) => {
      const row = await tx.waitlist.findUnique({ where: { id: waitlistId } });
      if (row?.status !== 'notified') return null;
      const contact = {
        email: row.guest_email,
        phoneE164: row.guest_phone_e164,
      };
      const id = await this.queue(tx, {
        storeId: row.store_id,
        kind: row.kind === 'walk_in' ? 'walk_in_ready' : 'waitlist_open',
        waitlistId,
        contact,
        language: row.guest_language,
        dedupeKey: `waiting:${waitlistId}:${offerMs}`,
      });
      return id && { id, storeId: row.store_id, contact, kind: row.kind };
    });
    if (!queued) return;
    if (chooseChannel(queued.contact)) this.dispatcher.kick();
    // 店頭の順番待ちは、店の人が目の前で呼ぶ
    else if (queued.kind !== 'walk_in') {
      await this.askToCall(queued.storeId, queued.id, 'no_contact');
    }
  }

  private async tellPayment(
    kind: PaymentKind,
    paymentId: string,
  ): Promise<void> {
    const queued = await this.transaction.run(async (tx) => {
      const payment = await tx.payments.findUnique({
        where: { id: paymentId },
        select: { ref_id: true },
      });
      const row = payment && (await readContents(tx, payment.ref_id));
      if (!row) return null;
      const contact = {
        email: row.guest_email,
        phoneE164: row.guest_phone_e164,
      };
      const id = await this.queue(tx, {
        storeId: row.store_id,
        kind,
        reservationId: row.id,
        paymentId,
        contact,
        language: row.guest_language,
        dedupeKey: `payment:${paymentId}:${kind}`,
      });
      return id && { id, storeId: row.store_id, contact };
    });
    if (!queued) return;
    if (chooseChannel(queued.contact)) this.dispatcher.kick();
    else if (kind === 'payment_request') {
      await this.askToCall(queued.storeId, queued.id, 'no_contact');
    }
  }

  private async send({ payload, attempt }: OutboxMessage): Promise<void> {
    const row = await this.transaction.db.messages.findUnique({
      where: { id: String(payload.messageId) },
    });
    if (row?.status !== 'queued') return;
    try {
      await this.deliver(
        row,
        payload.paymentId ? String(payload.paymentId) : null,
      );
    } catch (error) {
      const isRefused = error instanceof MessageRefused;
      if (!isRefused && attempt < MAX_ATTEMPTS) throw error;
      const reason = isRefused ? error.reason : 'provider_down';
      await this.finish(row, 'failed', reason);
      if (MUST_REACH.includes(row.kind as MessageKind)) {
        await this.askToCall(row.store_id, row.id, reason);
      }
    }
  }

  private async deliver(
    row: messages,
    paymentId: string | null,
  ): Promise<void> {
    const subject = await this.read(row, paymentId);
    const target = subject && chooseChannel(subject.contact);
    if (!subject || !target || (!paymentId && isTooLate(row, subject))) {
      // 中身が無い = 送る前に手続きが済んだ・予約が無くなった
      const reason = subject && !target ? 'no_contact' : 'too_late';
      return this.finish(row, 'skipped', reason);
    }
    const text = await this.composer.render(
      subject,
      row.kind as MessageKind,
      target.channel,
    );
    const { providerId, cost } = await this.sender.send({
      id: row.id,
      storeId: row.store_id,
      ...target,
      fromName: subject.store.name,
      replyTo: subject.store.replyTo,
      ...text,
    });
    const hide = (value: string | null) =>
      value?.replaceAll(subject.token, '…') ?? null;
    await this.transaction.db.messages.update({
      where: { id: row.id },
      data: {
        status: 'sent',
        sent_at: new Date(),
        channel: target.channel,
        recipient_masked: maskRecipient(target.channel, target.to),
        subject: hide(text.subject),
        body: hide(text.body),
        provider_id: providerId,
        cost_milli: cost?.milli ?? null,
        cost_currency: cost?.currency ?? null,
      },
      select: { id: true },
    });
  }

  private read(
    row: messages,
    paymentId: string | null,
  ): Promise<MessageSubject | null> {
    if (paymentId) {
      return this.composer.ofPayment(paymentId, row.kind as PaymentKind);
    }
    if (row.reservation_id) {
      return this.composer.ofReservation(row.reservation_id);
    }
    if (row.waitlist_id) return this.composer.ofWaiting(row.waitlist_id);
    return Promise.resolve(null);
  }

  private async finish(
    row: messages,
    status: 'skipped' | 'failed',
    error: MessageError,
  ): Promise<void> {
    await this.transaction.db.messages.update({
      where: { id: row.id },
      data: { status, error_code: error },
      select: { id: true },
    });
  }

  /** 受信箱に «電話してください» を置く。来店の前の連絡は、来店したか取り消された後なら置かない */
  private async askToCall(
    storeId: string,
    messageId: string,
    reason: MessageError,
  ): Promise<void> {
    const seq = await this.transaction.run(async (tx) => {
      const row = await tx.messages.findUniqueOrThrow({
        where: { id: messageId },
      });
      const booked =
        row.reservation_id &&
        (await tx.reservations.findUnique({
          where: { id: row.reservation_id },
          select: { status: true, arrived_at: true },
        }));
      if (
        booked &&
        isNoticeOver(row.kind, {
          status: booked.status as ReservationStatus,
          arrivedMs: booked.arrived_at?.getTime() ?? null,
        })
      ) {
        return null;
      }
      return this.writer.addInboxItem(tx, storeId, {
        kind: 'delivery_failed',
        reservationId: row.reservation_id,
        payload: {
          code: 'call_guest',
          messageId,
          messageKind: row.kind,
          reason,
          ...(row.waitlist_id ? { waitlistIds: [row.waitlist_id] } : {}),
        },
      });
    });
    if (seq !== null) this.writer.announce(storeId, seq);
  }

  /** この予約について最後に知らせた内容と、これまでの通数 */
  async readLast(
    tx: Tx,
    reservationId: string,
  ): Promise<{ last: LastMessage; count: number }> {
    const rows = await tx.messages.findMany({
      where: {
        reservation_id: reservationId,
        kind: { in: [...STATE_KINDS] },
      },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      select: { kind: true, dedupe_key: true, status: true },
    });
    // 届かなかったものは «知らせた» に数えない
    const last = rows.find((row) =>
      ['queued', 'sent', 'delivered'].includes(row.status),
    );
    return {
      last: last
        ? { kind: last.kind, digest: last.dedupe_key?.split(':').at(-1) ?? '' }
        : null,
      count: rows.length,
    };
  }

  /** 定期の見回りが無い環境（手元・試験の公開先）では、遅らせた分を自分で起こす */
  private kickLater(entries: readonly OutboxEntry[]): void {
    if (env.BOOKING_OUTBOX_DISPATCH !== 'inline') return;
    if (!entries.some((entry) => entry.notBefore)) return;
    this.dispatcher.kickAfter(STAFF_DELAY_MS + 1_000);
  }
}

/** 過ぎてから «お待ちしています» «空きました» を届けない */
function isTooLate(row: messages, subject: MessageSubject): boolean {
  const now = Date.now();
  if (row.waitlist_id) {
    return (
      subject.status !== 'notified' || (subject.facts.deadlineMs ?? now) < now
    );
  }
  if ((subject.startMs ?? now) <= now) return true;
  // 積んでから送るまでに状態が変わった。新しい状態の知らせが、この後に続いて届く
  return (
    (STATUS_OF[row.kind as MessageKind] ?? subject.status) !== subject.status
  );
}
const STATUS_OF: Partial<Record<MessageKind, string>> = {
  requested: 'requested',
  confirmed: 'confirmed',
  changed: 'confirmed',
  reminder: 'confirmed',
  cancelled: 'cancelled',
  request_declined: 'cancelled',
};

const PEOPLE: readonly string[] = ['member', 'staff', 'device', 'store_ai'];

export function planMessages(
  { before, after, patch, actor }: LedgerWritten,
  nowMs: number,
): OutboxEntry[] {
  const reservationIds = new Set(
    patch.flatMap((op) => {
      if (op.table === 'reservation_courses') return [op.reservationId];
      if (op.table !== 'reservations') return [];
      return [op.op === 'insert' ? op.row.id : op.id];
    }),
  );
  const notBefore = PEOPLE.includes(actor.kind)
    ? new Date(nowMs + STAFF_DELAY_MS)
    : undefined;
  const entries: OutboxEntry[] = [];
  for (const id of reservationIds) {
    const [was, now] = [before.reservations[id], after.reservations[id]];
    if (!now || now.startMs <= nowMs) continue;
    if (!['requested', 'confirmed', 'cancelled'].includes(now.status)) continue;
    // 仮押さえの時間切れ・やめた入力。客にはまだ何も約束していない
    if (now.status === 'cancelled' && was?.status === 'hold') continue;
    if (!isOurGuest({ source: now.source, cancel_reason: now.cancelReason })) {
      continue;
    }
    const isSame =
      was?.status === now.status &&
      was.startMs === now.startMs &&
      was.partySize === now.partySize &&
      before.courseLines[id] === after.courseLines[id];
    if (isSame) continue;
    entries.push({
      topic: SYNC,
      payload: { reservationId: id },
      coalesceKey: id,
      notBefore,
    });
  }
  for (const op of patch) {
    if (op.table !== 'waitlist' || op.op !== 'update') continue;
    const now = after.waitlist[op.id];
    if (now?.status !== 'notified') continue;
    if (before.waitlist[op.id]?.notifiedMs === now.notifiedMs) continue;
    entries.push({
      topic: WAITING,
      payload: { waitlistId: op.id, offerMs: now.offerExpiresMs ?? 0 },
      coalesceKey: op.id,
    });
  }
  return entries;
}
