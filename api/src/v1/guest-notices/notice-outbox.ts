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
 * アプリ内通知が届く利用者か。
 *
 * #2267 【設計】匿名の利用者には `users` の行が無く、「お知らせ」の一覧も端末の登録も使えない。利用者の ID が
 * あることだけで判断すると、何も届いていないお客様を「アプリで知らせた」と扱う。
 */
export const hasAppNotices = async (
  tx: Tx,
  userId: string | null,
): Promise<boolean> =>
  userId !== null &&
  (await tx.users.count({ where: { id: userId, deleted_at: null } })) > 0;

/** アプリにログインしている利用者が入れた予約か。連絡は、アプリ内通知にも届く */
export async function isAppReservation(
  tx: Tx,
  reservationId: string,
): Promise<boolean> {
  const row = await tx.reservations.findFirst({
    where: { id: reservationId, created_by_kind: { in: APP_GUESTS } },
    select: { created_by_id: true },
  });
  return hasAppNotices(tx, row?.created_by_id ?? null);
}

/** 空席待ちを登録したアプリの利用者。待ちの表は登録した人を持たないため、登録した操作（番号は待ちの ID と同じ）の記録から引く */
export async function readWaitingUserId(
  tx: Tx,
  storeId: string,
  waitlistId: string,
): Promise<string | null> {
  const created = await tx.reservation_events.findFirst({
    where: {
      store_id: storeId,
      batch_id: waitlistId,
      entity: 'waitlist',
      entity_id: waitlistId,
      actor_kind: { in: APP_GUESTS },
    },
    select: { actor_id: true },
  });
  return created?.actor_id ?? null;
}

/** アプリ内通知で知らせる予約・空席待ちか */
export const isToldInApp = async (
  tx: Tx,
  row: {
    store_id: string;
    reservation_id: string | null;
    waitlist_id: string | null;
  },
): Promise<boolean> => {
  if (row.reservation_id) return isAppReservation(tx, row.reservation_id);
  if (!row.waitlist_id) return false;
  const userId = await readWaitingUserId(tx, row.store_id, row.waitlist_id);
  return hasAppNotices(tx, userId);
};

/** 客への連絡（booking.messages）の ID の前に付けると、アプリ内通知の `idempotency_key` になる */
export const NOTICE_KEY_PREFIX = 'booking:';
const noticeKeyOf = (messageId: string) => `${NOTICE_KEY_PREFIX}${messageId}`;
/** 1 件の通知（`notifications.idempotency_key`）につき、アプリ内通知は 1 件 */
export const idempotencyKeyOf = (payload: GuestNoticePayload): string =>
  payload.messageId
    ? noticeKeyOf(payload.messageId)
    : `booking-visit:${payload.reservationId}`;
/** 客への連絡（booking.messages）のうち、アプリ内通知でも知らせたもの */
export async function readToldInApp(
  tx: Tx,
  messageIds: readonly string[],
): Promise<ReadonlySet<string>> {
  if (messageIds.length === 0) return new Set();
  const rows = await tx.notifications.findMany({
    where: { idempotency_key: { in: messageIds.map(noticeKeyOf) } },
    select: { idempotency_key: true },
  });
  const keys = new Set(rows.map((row) => row.idempotency_key));
  return new Set(messageIds.filter((id) => keys.has(noticeKeyOf(id))));
}

/** 状態を伝える連絡 */
const STATE_KINDS: readonly string[] = [
  'confirmed',
  'changed',
  'cancelled',
  'closure',
  'request_declined',
] satisfies GuestNoticeKind[];
/** 客に見える項目（shared/domain/ledger の Reservation の名前） */
const VISIBLE_FIELDS = ['status', 'startMs', 'partySize', 'courseLines'];
/**
 * 前の連絡の後に、本人のほかの誰かが、客に見える項目を変えたか。
 * 本人がその場で行った確定・変更・取消は、画面で確認しているため、端末への通知も店舗からの電話も要らない
 */
export async function isNewsToGuest(
  tx: Tx,
  message: { kind: string; id: string | null; reservationId: string | null },
): Promise<boolean> {
  const { kind, id, reservationId } = message;
  if (!STATE_KINDS.includes(kind) || !id || !reservationId) return true;
  const own = await tx.messages.findUnique({
    where: { id },
    select: { created_at: true },
  });
  if (!own) return false;
  const previous = await tx.messages.findFirst({
    where: {
      reservation_id: reservationId,
      id: { not: id },
      kind: { in: [...STATE_KINDS, 'requested'] },
      created_at: { lte: own.created_at },
    },
    orderBy: { created_at: 'desc' },
    select: { created_at: true },
  });
  const events = await tx.reservation_events.findMany({
    where: {
      reservation_id: reservationId,
      actor_kind: { notIn: APP_GUESTS },
      // 上限も付ける。送り直しのときに、この連絡より後の変更を数えない
      created_at: { gt: previous?.created_at, lte: own.created_at },
    },
    select: { changes: true },
  });
  return events.some(
    ({ changes }) =>
      // 予約の作成（row）は数えない。空席待ちのお客様へ案内する席は店舗が作るが、確定するのは承諾した本人である
      !('row' in (changes as object)) &&
      VISIBLE_FIELDS.some((field) => field in (changes as object)),
  );
}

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
    paymentId?: string | null;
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
    paymentId: message.paymentId ?? null,
  };
  await enqueueOutbox(tx, storeId, [{ topic: GUEST_NOTICE_TOPIC, payload }]);
}
