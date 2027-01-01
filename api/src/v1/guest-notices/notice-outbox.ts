import {
  isGuestNoticeKind,
  type GuestNoticeKind,
} from '@shared/domain/guestNotice';
import type { Tx } from '../../core/business';
import { enqueueOutbox } from '../../core/ledger';

export const GUEST_NOTICE_TOPIC = 'guest.notice';
/** 一般向けアプリの利用者が入れた予約。店・電話・POS が入れたものは、created_by_id が別の人を指す */
export const APP_GUESTS = ['guest', 'guest_ai'];

export type GuestNoticePayload = {
  kind: GuestNoticeKind;
  reservationId: string | null;
  waitlistId: string | null;
  /** 客への連絡（booking.messages）から作るとき、その行。来店後のお願いには無い */
  messageId: string | null;
  /** 支払いのお願いのとき、その支払い */
  paymentId: string | null;
};

/**
 * #2194 客への連絡 1 通を、アプリの通知にも積む。連絡（messages）を記録したトランザクションの中で呼ぶ。
 * アプリから入れた予約でなければ、何も積まない。
 *
 * 【設計】メールと SMS の代わりにはしない。通知を許可していない人・端末を替えた人には届かないため、
 * 連絡先があれば両方へ送る。
 */
export async function queueGuestNotice(
  tx: Tx,
  message: {
    id: string;
    storeId: string;
    kind: string;
    reservationId?: string | null;
    waitlistId?: string | null;
    paymentId?: string | null;
  },
): Promise<void> {
  const { id, storeId, kind } = message;
  if (!isGuestNoticeKind(kind)) return;
  const reservationId = message.reservationId ?? null;
  if (reservationId) {
    const count = await tx.reservations.count({
      where: {
        id: reservationId,
        created_by_kind: { in: APP_GUESTS },
        created_by_id: { not: null },
      },
    });
    if (count === 0) return;
  }
  const payload: GuestNoticePayload = {
    kind,
    reservationId,
    waitlistId: message.waitlistId ?? null,
    messageId: id,
    paymentId: message.paymentId ?? null,
  };
  await enqueueOutbox(tx, storeId, [{ topic: GUEST_NOTICE_TOPIC, payload }]);
}
