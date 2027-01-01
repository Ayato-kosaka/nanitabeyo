import { randomUUID } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { MessageError } from '@shared/contracts/messaging';
import {
  chooseChannel,
  maskRecipient,
  type MessageKind,
  messageLanguageOf,
} from '@shared/domain/messaging';
import type { messages } from '../../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../../core/business';
import {
  enqueueOutbox,
  type LedgerWritten,
  OutboxDispatcher,
  type OutboxEntry,
  type OutboxMessage,
  OutboxRegistry,
  OutboxRetryError,
} from '../../../core/ledger';
import { env } from '../../../core/config/env';
import {
  isAppReservation,
  isNewsToGuest,
  queueGuestNotice,
} from '../../guest-notices/notice-outbox';
import { OPEN_STATUSES } from '../payments/settlement';
import {
  digestOf,
  isBookedOnline,
  isOurGuest,
  type LastMessage,
  nextKind,
  STATE_KINDS,
} from './message-choice';
import {
  type Contact,
  type Contents,
  MessageComposer,
  type MessageSubject,
  readContents,
} from './message-composer';
import { GuestCallRequests, mustReach } from './guest-call-requests';
import { MessageRefused, MessageSender, SendFailed } from './message-sender';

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
/** 送信サービスが、同じ依頼の 2 回目を無視する期間（24 時間）より短くする */
const SAFE_RESEND_MS = 23 * 60 * 60_000;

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

/** 記録した 1 通。callSeq は、登録した «電話での連絡» の案件の番号（確定した後に announce へ渡す） */
type Queued = { storeId: string; callSeq: number | null };

/**
 * #2194 予約の動きを客に知らせる。
 *
 * 【設計】3 段に分ける。台帳の変更は «この予約を見直す» だけを積み（何通に当たるかを考えない）、
 * 見直しで 1 通を決めて記録し、送信がそれを届ける。途中で落ちても、記録のある 1 通だけがやり直される。
 *
 * #2267 【設計】メールアドレスの登録があるお客様にだけ、メールを送信する。登録が無いお客様には送信せず、
 * 「連絡先なし」と記録する。アプリ内通知も届かないお客様には、店舗が電話で連絡する（GuestCallRequests）。
 * 電話で受けた予約の確定・変更・取消は、お客様が電話で確認しているため、案件にしない
 */
@Injectable()
export class MessageDeliveryService implements OnModuleInit {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly composer: MessageComposer,
    private readonly sender: MessageSender,
    private readonly calls: GuestCallRequests,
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
        channel: target?.channel ?? 'email',
        language: messageLanguageOf(input.language),
        recipient_masked: target && maskRecipient(target.to),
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
      const { last, count } = await this.readLast(tx, row);
      const kind = nextKind(row, last, Date.now());
      if (!kind) return null;
      const contact = { email: row.guest_email };
      const id = await this.queue(tx, {
        storeId: row.store_id,
        kind,
        reservationId,
        contact,
        language: row.guest_language,
        dedupeKey: `state:${reservationId}:${count}:${kind}:${digestOf(row)}`,
      });
      if (!id) return null;
      const isCallNeeded =
        !chooseChannel(contact) &&
        mustReach(kind) &&
        // 店が電話で聞いた変更・取り消しは、本人が知っている。店から断るときだけ知らせる
        (kind === 'request_declined' ||
          (isBookedOnline(row) &&
            (await isNewsToGuest(tx, { id, kind, reservationId }))));
      return this.queued(tx, { id, storeId: row.store_id, isCallNeeded });
    });
    this.start(queued);
  }

  /**
   * メールアドレスの登録が無いため、送信していない通知を案件にする。
   *
   * 【設計】通知の記録と同じトランザクションの中で登録する。別にすると、記録だけが確定した場合に、
   * やり直しでは «知らせた» と数えられ、案件が登録されないまま失われる
   */
  private async queued(
    tx: Tx,
    {
      id,
      storeId,
      isCallNeeded,
    }: { id: string; storeId: string; isCallNeeded: boolean },
  ): Promise<Queued> {
    if (!isCallNeeded) return { storeId, callSeq: null };
    const row = await tx.messages.findUniqueOrThrow({ where: { id } });
    return { storeId, callSeq: await this.calls.add(tx, row, 'no_contact') };
  }

  /** 記録した 1 通の送信を始める。アプリ内通知も同じ仕組みで届けるため、宛先の有無によらず始める */
  private start(queued: Queued | null): void {
    if (!queued) return;
    this.dispatcher.kick();
    this.calls.announce(queued.storeId, queued.callSeq);
  }

  private async notifyWaiting(
    waitlistId: string,
    offerMs: number,
  ): Promise<void> {
    const queued = await this.transaction.run(async (tx) => {
      const row = await tx.waitlist.findUnique({ where: { id: waitlistId } });
      if (row?.status !== 'notified') return null;
      const contact = { email: row.guest_email };
      const kind = row.kind === 'walk_in' ? 'walk_in_ready' : 'waitlist_open';
      const id = await this.queue(tx, {
        storeId: row.store_id,
        kind,
        waitlistId,
        contact,
        language: row.guest_language,
        dedupeKey: `waiting:${waitlistId}:${offerMs}`,
      });
      if (!id) return null;
      const isCallNeeded = !chooseChannel(contact) && mustReach(kind);
      return this.queued(tx, { id, storeId: row.store_id, isCallNeeded });
    });
    this.start(queued);
  }

  private async tellPayment(
    kind: PaymentKind,
    paymentId: string,
  ): Promise<void> {
    const queued = await this.transaction.run(async (tx) => {
      const payment = await tx.payments.findUnique({
        where: { id: paymentId },
        select: { ref_id: true, status: true },
      });
      const row = payment && (await readContents(tx, payment.ref_id));
      if (!row) return null;
      const contact = { email: row.guest_email };
      const id = await this.queue(tx, {
        storeId: row.store_id,
        kind,
        reservationId: row.id,
        paymentId,
        contact,
        language: row.guest_language,
        dedupeKey: `payment:${paymentId}:${kind}`,
      });
      if (!id) return null;
      // 登録する前に免除した・支払い済みの請求について、店舗に電話を依頼しない
      const isCallNeeded =
        !chooseChannel(contact) &&
        mustReach(kind) &&
        OPEN_STATUSES.includes(payment.status);
      return this.queued(tx, { id, storeId: row.store_id, isCallNeeded });
    });
    this.start(queued);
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
      if (!isRefused && attempt < MAX_ATTEMPTS) throw forOutbox(error);
      await this.finish(
        row,
        'failed',
        isRefused ? error.reason : 'provider_down',
      );
    }
  }

  /**
   * 1 通を送信する。
   *
   * 【設計】送信の直前に、宛先（伏せた形）・本文・時刻（sending_at）を記録する。処理が中断した場合と、到達の通知が
   * 送信の記録より先に届いた場合に、何を送信したかが残る。やり直しの 2 回目は、送信サービスが無視する。
   * 無視される期間を過ぎた通知は、2 通届くことを避けるため、もう一度送信しない。
   */
  private async deliver(
    row: messages,
    paymentId: string | null,
  ): Promise<void> {
    const waitedMs = Date.now() - (row.sending_at?.getTime() ?? Date.now());
    if (waitedMs > SAFE_RESEND_MS) throw new MessageRefused('result_unknown');
    const subject = await this.read(row, paymentId);
    const target = subject && chooseChannel(subject.contact);
    if (!subject || !target || (!paymentId && isTooLate(row, subject))) {
      // 内容が無い = 送信の前に手続きが済んだか、予約が無くなった
      const reason = subject && !target ? 'no_contact' : 'too_late';
      return this.finish(row, 'skipped', reason);
    }
    const text = await this.composer.render(subject, row.kind as MessageKind);
    const { db } = this.transaction;
    const hide = (value: string | null) =>
      value?.replaceAll(subject.token, '…') ?? null;
    const { count } = await db.messages.updateMany({
      where: { id: row.id, status: 'queued', sending_at: row.sending_at },
      data: {
        // 1 回目の時刻を残す（送信サービスが 2 回目を無視する期間は、1 回目から数える）
        sending_at: row.sending_at ?? new Date(),
        channel: target.channel,
        recipient_masked: maskRecipient(target.to),
        subject: hide(text.subject),
        body: hide(text.body),
      },
    });
    // 同じ通知を、別の処理が先に送信し始めた
    if (count === 0) return;
    const sent = await this.sender.send({
      id: row.id,
      storeId: row.store_id,
      ...target,
      fromName: subject.store.name,
      replyTo: subject.store.replyTo,
      ...text,
      isDemo: subject.store.isDemo,
    });
    // 到達の通知が先に届いていることがある。状態と時刻を、前の段階へ戻さない
    await db.$executeRaw`
      UPDATE booking.messages SET status = CASE status WHEN 'queued' THEN 'sent' ELSE status END,
        sent_at = COALESCE(sent_at, now()), provider_id = COALESCE(provider_id, ${sent.providerId})
      WHERE id = ${row.id}::uuid`;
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

  /**
   * 送信できずに終わった記録を残す。未達のままにできない通知は、電話での連絡が必要な案件にする
   * （送信を待つ間に、メールアドレスが削除された通知を含む）
   */
  private async finish(
    row: messages,
    status: 'skipped' | 'failed',
    reason: MessageError,
  ): Promise<void> {
    const seq = await this.transaction.run(async (tx) => {
      // 送信の途中で到達の通知が届いた場合は、その結果を残す
      const { count } = await tx.messages.updateMany({
        where: { id: row.id, status: 'queued' },
        data: { status, error_code: reason },
      });
      if (count === 0 || !mustReach(row.kind)) return null;
      return status === 'failed' || reason === 'no_contact'
        ? this.calls.add(tx, row, reason)
        : null;
    });
    this.calls.announce(row.store_id, seq);
  }

  /** この予約について最後に知らせた内容と、これまでの通数 */
  async readLast(
    tx: Tx,
    { id: reservationId, guest_email: email }: Contents,
  ): Promise<{ last: LastMessage; count: number }> {
    const rows = await tx.messages.findMany({
      where: {
        reservation_id: reservationId,
        kind: { in: [...STATE_KINDS] },
      },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      select: {
        kind: true,
        dedupe_key: true,
        status: true,
        error_code: true,
      },
    });
    const isWithoutEmail = (row: { error_code: string | null }) =>
      row.error_code === ('no_contact' satisfies MessageError);
    // #2267 メールアドレスの登録が無い間は、アプリ内通知か、店舗からの電話で知らせている。後から登録された場合は、
    // アプリ内通知で知らせた予約を除き、そのアドレスへまだ知らせていないものとして扱う
    const isToldOtherwise =
      rows.some(isWithoutEmail) &&
      (!email || (await isAppReservation(tx, reservationId)));
    // 未達のものは «知らせた» に数えない。苦情は、届いた後の申し出
    const last = rows.find(
      (row) =>
        ['queued', 'sent', 'delivered', 'complained'].includes(row.status) ||
        (isToldOtherwise && isWithoutEmail(row)),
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

/** 待ち時間の指定がある失敗は、その時間だけ待つ。ほかは、失敗の回数に応じて延ばす（core/ledger/outbox.ts） */
function forOutbox(error: unknown): unknown {
  return error instanceof SendFailed && error.retryAfterSeconds !== null
    ? new OutboxRetryError(error.message, error.retryAfterSeconds)
    : error;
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
