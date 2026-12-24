import type { ReservationImpact } from '@shared/contracts/stores';
import { fromDateColumn } from './store-values';

/** 店舗が受けた予約。入力の途中（hold）は、数分で消えるか確定するので数えない */
export const TAKEN = ['requested', 'confirmed', 'seated', 'paid'];
const LISTED = 200;

export const impactColumns = {
  id: true,
  service_date: true,
  start_at: true,
  end_at: true,
  party_size: true,
  guest_name: true,
  guest_phone_e164: true,
  status: true,
} as const;
type Row = {
  id: string;
  service_date: Date;
  start_at: Date;
  party_size: number;
  guest_name: string | null;
  guest_phone_e164: string | null;
  status: string;
};

/** 設定の変更によって、店舗からの連絡が必要になる予約 */
export const toImpact = (affected: readonly Row[]): ReservationImpact => ({
  count: affected.length,
  covers: affected.reduce((sum, row) => sum + row.party_size, 0),
  reservations: affected.slice(0, LISTED).map((row) => ({
    id: row.id,
    serviceDate: fromDateColumn(row.service_date),
    startMs: row.start_at.getTime(),
    partySize: row.party_size,
    guestName: row.guest_name,
    phoneTail: row.guest_phone_e164?.slice(-4) ?? null,
    status: row.status,
  })),
});
