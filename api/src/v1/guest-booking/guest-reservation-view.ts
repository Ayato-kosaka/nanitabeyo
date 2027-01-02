import type { GuestReservation } from '@shared/contracts/guestBooking';
import type {
  CancelledBy,
  LedgerSettings,
  ReservationPaymentStatus,
} from '@shared/domain/ledger/types';
import type { ReservationStatus } from '@shared/domain/reservationStatus';
import type { Prisma } from '../../../../shared/prisma/client';
import { type Tx, notFound } from '../../core/business';
import { whereOfGuestLink } from '../../core/business/guest-links';
import { guestLinkToken } from '../../core/business/secrets';
import type { GuestStore } from './guest-stores';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** 来店からこれだけ過ぎた予約は、リンクを知っていても開かない（古いメールから名前と連絡先が見え続けないように） */
const LINK_LIFE_MS = 90 * DAY;

export const GUEST_RESERVATION_SELECT = {
  id: true,
  store_id: true,
  code: true,
  status: true,
  source: true,
  start_at: true,
  end_at: true,
  service_date: true,
  party_size: true,
  child_count: true,
  guest_name: true,
  guest_phone_e164: true,
  guest_email: true,
  guest_request: true,
  allergies: true,
  occasion: true,
  late_minutes: true,
  guest_confirmed_at: true,
  cancelled_by: true,
  hold_expires_at: true,
  created_at: true,
  payment_status: true,
  is_private_hire: true,
  seat_types: { select: { id: true, name: true } },
  reservation_courses: {
    orderBy: { id: 'asc' },
    select: {
      course_id: true,
      name: true,
      quantity: true,
      unit_amount: true,
      currency: true,
      content: true,
    },
  },
} satisfies Prisma.reservationsSelect;
export type GuestReservationRow = Prisma.reservationsGetPayload<{
  select: typeof GUEST_RESERVATION_SELECT;
}>;

export async function openByToken(
  tx: Tx,
  token: string,
): Promise<GuestReservationRow> {
  const row = await tx.reservations.findFirst({
    where: await whereOfGuestLink(tx, token, 'manage_token_hash'),
    select: GUEST_RESERVATION_SELECT,
  });
  if (!row || row.status === 'deleted') throw notFound('RESERVATION_NOT_FOUND');
  if (Date.now() - row.end_at.getTime() > LINK_LIFE_MS) {
    throw notFound('RESERVATION_NOT_FOUND');
  }
  return row;
}
export const openById = (tx: Tx, id: string): Promise<GuestReservationRow> =>
  tx.reservations.findUniqueOrThrow({
    where: { id },
    select: GUEST_RESERVATION_SELECT,
  });

/** この予約を開く鍵。予約の ID から決まる */
export const manageTokenOf = (reservationId: string) =>
  guestLinkToken('m', reservationId);
export const waitTokenOf = (waitlistId: string) =>
  guestLinkToken('w', waitlistId);

export const serviceDateText = (date: Date) => date.toISOString().slice(0, 10);
export const statusOf = (row: Pick<GuestReservationRow, 'status'>) =>
  row.status as ReservationStatus;

export function toGuestReservation(
  row: GuestReservationRow,
  store: GuestStore,
  settings: LedgerSettings,
  extra: Pick<GuestReservation, 'cancelPolicyText' | 'payment' | 'settlement'>,
): GuestReservation {
  const startMs = row.start_at.getTime();
  const changeDeadlineMs = startMs - settings.webChangeDeadlineMinutes * MINUTE;
  const nowMs = Date.now();
  const status = statusOf(row);
  // 提携サイトの予約は、そのサイトで変えてもらう（店の台帳だけが変わると、食い違ったまま気づけない）
  const isOwn = row.source !== 'site_controller';
  const isInTime = nowMs <= changeDeadlineMs;
  return {
    id: row.id,
    code: row.code,
    status,
    storeId: row.store_id,
    storeKey: store.isOpenToGuests ? store.key : null,
    restaurantId: store.restaurantId,
    storeName: store.name,
    storePhone: store.phone,
    storeAddress: store.address,
    timeZone: store.timeZone,
    isPractice: store.isDemo,
    startMs,
    endMs: row.end_at.getTime(),
    serviceDate: serviceDateText(row.service_date),
    partySize: row.party_size,
    childCount: row.child_count,
    seatType: row.seat_types,
    courses: row.reservation_courses.map((line) => ({
      courseId: line.course_id,
      name: line.name,
      quantity: line.quantity,
      unitAmount: line.unit_amount === null ? null : Number(line.unit_amount),
      currency: line.currency,
      content: line.content,
    })),
    guestName: row.guest_name,
    hasEmail: row.guest_email !== null,
    request: row.guest_request,
    allergies: row.allergies,
    occasion: row.occasion,
    lateMinutes: row.late_minutes,
    isGuestConfirmed: row.guest_confirmed_at !== null,
    cancelledBy: row.cancelled_by as CancelledBy | null,
    holdExpiresMs:
      status === 'hold' ? (row.hold_expires_at?.getTime() ?? null) : null,
    paymentStatus: row.payment_status as ReservationPaymentStatus,
    payment: extra.payment,
    settlement: extra.settlement,
    cancelPolicyText: extra.cancelPolicyText,
    changeDeadlineMs,
    canChange:
      isOwn &&
      isInTime &&
      (status === 'requested' || status === 'confirmed') &&
      !row.is_private_hire,
    canCancel:
      isOwn &&
      ((status === 'requested' && nowMs < startMs) ||
        (status === 'confirmed' && isInTime)),
  };
}
