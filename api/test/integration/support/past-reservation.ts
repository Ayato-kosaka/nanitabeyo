import { randomUUID } from 'node:crypto';
import type { ReservationSource } from '@shared/domain/ledger/types';
import type { ReservationStatus } from '@shared/domain/reservationStatus';
import { toInstant } from '@shared/domain/serviceDate';
import type { TestApi } from './api';

export type PastReservation = {
  status?: ReservationStatus;
  source?: ReservationSource;
  people?: number;
  /** 25 は翌日の 1 時。深夜営業の来店を、前の営業日に入れる */
  hour?: number;
  bill?: number;
  guestId?: string;
  guest?: { name: string; phoneE164?: string };
  /** 来店日の何日前に予約したか */
  lead?: number;
  confirmed?: boolean;
  cancelledDaysBefore?: number;
  timeZone?: string;
};

/** 過ぎた日の予約を、台帳の行として直接入れる（台帳の操作では、過去の日に予約を作れない） */
export async function addPastReservation(
  api: TestApi,
  storeId: string,
  serviceDate: string,
  extra: PastReservation = {},
): Promise<string> {
  const { status = 'left', hour = 18, lead = 2 } = extra;
  const { timeZone = 'Asia/Tokyo' } = extra;
  const start = toInstant(serviceDate, hour * 60, timeZone);
  const end = new Date(start.getTime() + 120 * 60_000);
  const booked = new Date(start.getTime() - lead * 86_400_000);
  const isVisited = ['seated', 'paid', 'left'].includes(status);
  const id = randomUUID();
  await api.db.reservations.create({
    data: {
      id,
      store_id: storeId,
      code: id.slice(0, 8),
      status,
      source: extra.source ?? 'phone',
      party_size: extra.people ?? 2,
      service_date: new Date(serviceDate),
      start_at: start,
      end_at: end,
      created_at: booked,
      confirmed_at: extra.confirmed === false ? null : booked,
      cancelled_at:
        status === 'cancelled'
          ? new Date(
              start.getTime() - (extra.cancelledDaysBefore ?? 0) * 86_400_000,
            )
          : null,
      seated_at: isVisited ? start : null,
      left_at:
        status === 'left' ? new Date(start.getTime() + 90 * 60_000) : null,
      bill_amount: extra.bill,
      guest_id: extra.guestId,
      guest_name: extra.guest?.name,
      guest_phone_e164: extra.guest?.phoneE164,
    },
  });
  return id;
}
