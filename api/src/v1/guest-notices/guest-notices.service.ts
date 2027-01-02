import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  type GuestNoticeData,
  type GuestNoticeFacts,
  type GuestNoticeKind,
  guestNoticeText,
  noticeLanguageOf,
  REMINDER_CATEGORY,
  RESERVATION_NOTICE,
  WAITLIST_NOTICE,
} from '@shared/domain/guestNotice';
import type { ExpoPushMessage } from 'expo-server-sdk';
import { BusinessTransaction } from '../../core/business';
import {
  enqueueOutbox,
  OutboxDispatcher,
  OutboxRegistry,
} from '../../core/ledger';
import { OPEN_STATUSES } from '../business/payments/settlement';
import { GuestStores } from '../guest-booking/guest-stores';
import {
  NotificationsRepository,
  waitingFromMs,
} from '../notifications/notifications.repository';
import { NotificationsService } from '../notifications/notifications.service';
import {
  APP_GUESTS,
  GUEST_NOTICE_TOPIC,
  type GuestNoticePayload,
} from './notice-outbox';

type Notice = {
  userId: string;
  storeId: string;
  targetId: string;
  facts: GuestNoticeFacts;
  /** これを過ぎたら、端末へ届けない */
  expiresMs: number | null;
};
/** 状態を伝える連絡。本人の操作の結果なら、画面で見ているので通知しない */
const STATE_KINDS: readonly GuestNoticeKind[] = [
  'confirmed',
  'changed',
  'cancelled',
  'closure',
  'request_declined',
];
/** 客に見える項目（shared/domain/ledger の Reservation の名前） */
const VISIBLE_FIELDS = ['status', 'startMs', 'partySize', 'courseLines'];
/** 届けるときに予約がこの状態でなければ、古い連絡なので送らない */
const STATUS_OF: Partial<Record<GuestNoticeKind, string>> = {
  confirmed: 'confirmed',
  changed: 'confirmed',
  reminder: 'confirmed',
  cancelled: 'cancelled',
  closure: 'cancelled',
  request_declined: 'cancelled',
};
/** 席に着いた記録のある予約だけを «来店した» とみなす */
const VISITED = ['seated', 'paid', 'left'];
const SWEEP_LIMIT = 500;

/**
 * #2194 アプリから予約した人への通知（プッシュ通知と «お知らせ» の一覧）と、来店後の投稿のお願い。
 *
 * 【設計】既存の通知の表と配信（v1/notifications）に載せる。未読の数・受信の設定・端末の登録を、
 * 予約のために 2 つ目を作らないため。
 */
@Injectable()
export class GuestNoticesService implements OnModuleInit {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly outbox: OutboxRegistry,
    private readonly dispatcher: OutboxDispatcher,
    private readonly stores: GuestStores,
    private readonly notices: NotificationsRepository,
    private readonly modules: ModuleRef,
  ) {}

  onModuleInit(): void {
    this.outbox.handle(GUEST_NOTICE_TOPIC, ({ payload }) =>
      this.deliver(payload as GuestNoticePayload),
    );
  }

  private async deliver(payload: GuestNoticePayload): Promise<void> {
    const { kind, messageId } = payload;
    if (!(await this.isNewsToGuest(payload))) return;
    if (kind === 'payment_request' && !(await this.isAwaited(payload))) return;
    const notice = payload.waitlistId
      ? await this.ofWaiting(payload.waitlistId)
      : await this.ofReservation(payload);
    if (!notice) return;
    const { userId, facts, targetId } = notice;
    // 匿名の利用者には行が無い。端末の登録も «お知らせ» も使えないので、メールと SMS だけになる
    const user = await this.transaction.db.users.findUnique({
      where: { id: userId },
      select: { preferred_locale: true, deleted_at: true },
    });
    if (!user || user.deleted_at) return;

    const kindOf = {
      targetTable: payload.waitlistId ? WAITLIST_NOTICE : RESERVATION_NOTICE,
      actionType: kind,
    };
    const notificationId = await this.notices.createNotice(userId, {
      action_type: kind,
      target_table: kindOf.targetTable,
      target_id: targetId,
      idempotency_key: messageId
        ? `booking:${messageId}`
        : visitKey(notice.targetId),
    });
    // 【設計】リクエストごとに作られる部品なので、送るときに取り出す。constructor で受け取ると、
    // このクラスもリクエストごとになり、上の onModuleInit が呼ばれず、送信の処理が登録されない
    const push = await this.modules.resolve(NotificationsService, undefined, {
      strict: false,
    });
    const { allowed } = await push.isPushAllowedForKind(userId, kindOf);
    if (!allowed) return;
    if (!(await this.notices.claimNoticePush(notificationId, userId))) return;
    const store = await this.stores.ofReservation(
      this.transaction.db,
      notice.storeId,
    );
    const data: GuestNoticeData = {
      type: 'booking',
      kind,
      reservationId: payload.reservationId,
      restaurantId: store.restaurantId,
    };
    const message: Omit<ExpoPushMessage, 'to'> = {
      title: store.name,
      body: guestNoticeText(
        kind,
        facts,
        noticeLanguageOf(user.preferred_locale),
      ),
      data,
      sound: 'default',
      priority: 'high',
      ...(kind === 'reminder' ? { categoryId: REMINDER_CATEGORY } : {}),
      ...(notice.expiresMs
        ? { expiration: Math.floor(notice.expiresMs / 1000) }
        : {}),
    };
    await push.sendPushNotification(userId, message);
  }

  /** 前の連絡のあとに、本人のほかの誰かが、客に見える項目を変えたか */
  private async isNewsToGuest({
    kind,
    messageId,
    reservationId,
  }: GuestNoticePayload): Promise<boolean> {
    if (!STATE_KINDS.includes(kind) || !messageId || !reservationId) {
      return true;
    }
    const { db } = this.transaction;
    const message = await db.messages.findUnique({
      where: { id: messageId },
      select: { created_at: true },
    });
    if (!message) return false;
    const previous = await db.messages.findFirst({
      where: {
        reservation_id: reservationId,
        id: { not: messageId },
        kind: { in: [...STATE_KINDS, 'requested'] },
        created_at: { lte: message.created_at },
      },
      orderBy: { created_at: 'desc' },
      select: { created_at: true },
    });
    const events = await db.reservation_events.findMany({
      where: {
        reservation_id: reservationId,
        actor_kind: { notIn: APP_GUESTS },
        // 上限も付ける。送り直しのときに、この連絡より後の変更を数えない
        created_at: { gt: previous?.created_at, lte: message.created_at },
      },
      select: { changes: true },
    });
    return events.some(({ changes }) =>
      VISIBLE_FIELDS.some((field) => field in (changes as object)),
    );
  }

  /** 積んだ後・届ける前に、店が免除した・客が払った支払いを、もう頼まない */
  private async isAwaited({ paymentId }: GuestNoticePayload): Promise<boolean> {
    if (!paymentId) return false;
    const payment = await this.transaction.db.payments.findUnique({
      where: { id: paymentId },
      select: { status: true },
    });
    return payment !== null && OPEN_STATUSES.includes(payment.status);
  }

  private async ofReservation({
    kind,
    reservationId,
  }: GuestNoticePayload): Promise<Notice | null> {
    const row = await this.transaction.db.reservations.findFirst({
      where: { id: reservationId ?? '', created_by_kind: { in: APP_GUESTS } },
      select: {
        id: true,
        store_id: true,
        created_by_id: true,
        status: true,
        start_at: true,
        party_size: true,
        stores_reservations_store_idTostores: { select: { timezone: true } },
      },
    });
    if (!row?.created_by_id) return null;
    if ((STATUS_OF[kind] ?? row.status) !== row.status) return null;
    if (kind === 'visit_followup' && !VISITED.includes(row.status)) return null;
    const startMs = row.start_at.getTime();
    const isAfterVisit = kind === 'visit_followup' || kind === 'fee_charged';
    if (!isAfterVisit && startMs <= Date.now()) return null;
    return {
      userId: row.created_by_id,
      storeId: row.store_id,
      targetId: row.id,
      expiresMs: isAfterVisit ? null : startMs,
      facts: {
        startMs,
        timeZone: row.stores_reservations_store_idTostores.timezone,
        partySize: row.party_size,
      },
    };
  }

  private async ofWaiting(waitlistId: string): Promise<Notice | null> {
    const { db } = this.transaction;
    const row = await db.waitlist.findUnique({
      where: { id: waitlistId },
      include: { stores: { select: { timezone: true } } },
    });
    const deadlineMs = row?.offer_expires_at?.getTime() ?? null;
    if (row?.status !== 'notified' || !deadlineMs) return null;
    if (deadlineMs <= Date.now()) return null;
    // 待ちの表は登録した人を持たない。登録した操作の番号は待ちの ID と同じなので、その記録から引く
    const created = await db.reservation_events.findFirst({
      where: {
        store_id: row.store_id,
        batch_id: waitlistId,
        entity: 'waitlist',
        entity_id: waitlistId,
        actor_kind: { in: APP_GUESTS },
      },
      select: { actor_id: true },
    });
    if (!created?.actor_id) return null;
    const { timezone } = row.stores;
    return {
      userId: created.actor_id,
      storeId: row.store_id,
      targetId: row.id,
      expiresMs: deadlineMs,
      facts: {
        startMs: waitingFromMs(row, timezone),
        timeZone: timezone,
        partySize: row.party_size,
        deadlineMs,
      },
    };
  }

  /**
   * 来店後のお願い。1 時間ごとに呼ばれる。何度呼んでも、1 件の予約に 1 回だけ。
   *
   * 【設計】
   * - 見返りを付けず、よい感想を頼まない（景品表示法の «ステルスマーケティング» の規制と、店の信用のため）
   * - 退店から 2 時間あけ、店の時刻で 10 時〜21 時の間だけ送る。夜の来店には翌日の昼に届く
   * - 同じ店へ通う人に毎回は送らない（30 日に 1 回）。来店のあとに投稿した人にも送らない
   */
  async sweepVisits(): Promise<{ queued: number }> {
    const rows = await this.transaction.db.$queryRaw<
      { id: string; store_id: string }[]
    >`
      SELECT DISTINCT ON (b.created_by_id, b.store_id) b.id, b.store_id
      FROM business.stores t
        JOIN booking.reservations b ON b.store_id = t.id
          AND b.start_at > now() - interval '4 days'
          AND b.end_at BETWEEN now() - interval '3 days' AND now() - interval '2 hours'
          AND b.status = ANY(${VISITED})
          AND b.created_by_kind = ANY(${APP_GUESTS})
        JOIN users m ON m.id = b.created_by_id AND m.deleted_at IS NULL
      WHERE t.status <> 'closed' AND NOT t.is_demo AND t.restaurant_id IS NOT NULL
        AND extract(hour FROM now() AT TIME ZONE t.timezone) BETWEEN 10 AND 20
        AND NOT EXISTS (
          SELECT 1 FROM dish_reviews v JOIN dishes h ON h.id = v.dish_id
          WHERE v.user_id = b.created_by_id AND h.restaurant_id = t.restaurant_id
            AND v.created_at > b.start_at)
        AND NOT EXISTS (
          SELECT 1 FROM notification_recipients q
            JOIN notifications n ON n.id = q.notification_id
              AND n.target_table = ${RESERVATION_NOTICE} AND n.action_type = 'visit_followup'
            JOIN booking.reservations p ON p.id = n.target_id
          WHERE q.recipient_id = b.created_by_id AND p.store_id = b.store_id
            AND n.created_at > now() - interval '30 days')
      ORDER BY b.created_by_id, b.store_id, b.start_at DESC
      LIMIT ${SWEEP_LIMIT}`;
    for (const row of rows) {
      const payload: GuestNoticePayload = {
        kind: 'visit_followup',
        reservationId: row.id,
        waitlistId: null,
        messageId: null,
        paymentId: null,
      };
      await this.transaction.run((tx) =>
        enqueueOutbox(tx, row.store_id, [
          { topic: GUEST_NOTICE_TOPIC, coalesceKey: row.id, payload },
        ]),
      );
    }
    if (rows.length > 0) this.dispatcher.kick();
    return { queued: rows.length };
  }
}

const visitKey = (reservationId: string) => `booking-visit:${reservationId}`;
