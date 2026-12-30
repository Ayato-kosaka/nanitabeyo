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
};

/** 一般向けアプリの利用者が入れた予約か。連絡は、アプリの通知にも届く */
export const isAppReservation = async (
  tx: Tx,
  reservationId: string,
): Promise<boolean> =>
  (await tx.reservations.count({
    where: {
      id: reservationId,
      created_by_kind: { in: APP_GUESTS },
      created_by_id: { not: null },
    },
  })) > 0;

/**
 * #2194 客への連絡 1 通を、アプリの通知にも積む。連絡（messages）を記録したトランザクションの中で呼ぶ。
 * アプリから入れた予約でなければ、何も積まない。
 *
 * 【設計】メールの代わりにはしない。通知を許可していない人・端末を替えた人には届かないため、
 * メールアドレスの登録があれば両方へ送る。
 */
export async function queueGuestNotice(
  tx: Tx,
  message: {
    id: string;
    storeId: string;
    kind: string;
    reservationId?: string | null;
    waitlistId?: string | null;
  },
): Promise<void> {
  const { id, storeId, kind } = message;
  if (!isGuestNoticeKind(kind)) return;
  const reservationId = message.reservationId ?? null;
  if (reservationId && !(await isAppReservation(tx, reservationId))) return;
  const payload: GuestNoticePayload = {
    kind,
    reservationId,
    waitlistId: message.waitlistId ?? null,
    messageId: id,
  };
  await enqueueOutbox(tx, storeId, [{ topic: GUEST_NOTICE_TOPIC, payload }]);
}
