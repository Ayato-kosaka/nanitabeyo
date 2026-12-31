import type { ReservationSource } from '@shared/domain/ledger/types';
import type {
  GuestExportRow,
  MenuExportRow,
  ReservationExportRow,
} from '@shared/domain/import/export';
import type { ReservationStatus } from '@shared/domain/reservationStatus';
import { toServiceTime } from '@shared/domain/serviceDate';
import type { Prisma } from '../../../../../shared/prisma/client';
import {
  firstOf,
  groupRows,
  type GuestGroup,
  isoDate,
} from '../guests/guest-view';
import { fromDateColumn } from '../stores/store-values';

/** 書き出しに出す経路の名前。台帳の画面（features/ledger/messages.ts の sourceMessages）と同じ言い方にする */
export const SOURCE_LABELS: Readonly<Record<ReservationSource, string>> = {
  phone: '電話',
  walk_in: 'ウォークイン',
  store_page: '店舗ページ',
  store_site: '店舗のサイト',
  ai_chat: 'AI（文字）',
  ai_voice: 'AI（電話）',
  site_controller: 'グルメサイト',
  pos: 'レジ',
  staff: '店舗で入力',
  import: '取り込み',
};

export const RESERVATION_COLUMNS = {
  guests: { select: { name_kana: true, company: true } },
  staff: { select: { name: true } },
  reservation_courses: { select: { name: true, quantity: true } },
  reservation_tables: { select: { tables: { select: { name: true } } } },
} satisfies Prisma.reservationsInclude;
type ReservationRow = Prisma.reservationsGetPayload<{
  include: typeof RESERVATION_COLUMNS;
}>;

export function toReservationRow(
  row: ReservationRow,
  timeZone: string,
): ReservationExportRow {
  const serviceDate = fromDateColumn(row.service_date);
  return {
    code: row.code,
    receivedAt: dateTimeText(row.created_at, timeZone),
    serviceDate,
    startMinute: minuteOn(serviceDate, row.start_at, timeZone),
    endMinute: minuteOn(serviceDate, row.end_at, timeZone),
    partySize: row.party_size,
    childCount: row.child_count,
    status: row.status as ReservationStatus,
    sourceLabel: SOURCE_LABELS[row.source as ReservationSource] ?? row.source,
    courses: row.reservation_courses,
    tableNames: row.reservation_tables.map((seat) => seat.tables.name),
    billAmount: row.bill_amount === null ? null : Number(row.bill_amount),
    staffName: row.staff?.name ?? null,
    occasion: row.occasion,
    guestName: row.guest_name,
    guestNameKana: row.guests?.name_kana ?? null,
    guestPhoneE164: row.guest_phone_e164,
    guestEmail: row.guest_email,
    guestCompany: row.guests?.company ?? null,
    allergies: row.allergies,
    guestRequest: row.guest_request,
    staffNote: row.staff_note,
  };
}

/** 統合した顧客は、顧客の画面と同じく 1 行にまとめる（guest-view.ts）。連絡先と回数が画面と食い違わない */
export function toGuestRow(
  group: GuestGroup,
  agreedAt: Date | null,
  timeZone: string,
): GuestExportRow {
  const { root } = group;
  const rows = groupRows(group);
  const union = (lists: readonly (readonly string[])[]) => [
    ...new Set(lists.flat()),
  ];
  const dateOf = (at: Date | null) =>
    at && toServiceTime(at, timeZone, 24).serviceDate;
  const lastVisits = [
    dateOf(root.last_visit_at),
    ...rows.map((row) => isoDate(row.imported_last_visit_on)),
  ].filter((date) => date !== null);
  const firstVisits = [
    dateOf(root.first_visit_at),
    ...rows.map((row) => isoDate(row.imported_first_visit_on)),
  ].filter((date) => date !== null);
  return {
    id: root.id,
    name: root.name,
    nameKana: firstOf(group, 'name_kana'),
    company: firstOf(group, 'company'),
    phoneE164: firstOf(group, 'phone_e164'),
    email: firstOf(group, 'email'),
    birthday: isoDate(firstOf(group, 'birthday')),
    allergies: union(rows.map((row) => row.allergies)),
    preferences: firstOf(group, 'preferences'),
    note: firstOf(group, 'note'),
    tags: union(rows.map((row) => row.tags)),
    isVip: rows.some((row) => row.is_vip),
    isBlocked: rows.some((row) => row.is_blocked),
    // 台帳での回数は残した側に全員分が入る。前の台帳から引き継いだ回数だけは行ごとに持つ
    visitCount:
      root.visit_count +
      rows.reduce((sum, row) => sum + row.imported_visit_count, 0),
    noShowCount: root.no_show_count,
    cancelCount: root.cancel_count,
    firstVisitOn: firstVisits.sort()[0] ?? null,
    lastVisitOn: lastVisits.sort().at(-1) ?? null,
    // 同意は、残した顧客の値だけを使う。統合した相手の同意で «可» にしない
    marketingOptIn: root.marketing_opt_in,
    marketingAgreedOn: root.marketing_opt_in ? dateOf(agreedAt) : null,
  };
}

export const MENU_COLUMNS = {
  restaurant_menu_sections: { select: { name: true } },
  restaurant_menu_item_options: {
    where: { kind: 'size' },
    orderBy: { sort_order: 'asc' },
  },
} satisfies Prisma.restaurant_menu_itemsInclude;
type MenuRow = Prisma.restaurant_menu_itemsGetPayload<{
  include: typeof MENU_COLUMNS;
}>;

export function toMenuRow(row: MenuRow): MenuExportRow {
  const amount = (value: bigint | null) =>
    value === null ? null : Number(value);
  const english = (field: 'name' | 'description') => {
    const texts = row.translations as {
      en?: Record<string, unknown>;
    } | null;
    const text = texts?.en?.[field];
    return typeof text === 'string' ? text : null;
  };
  return {
    id: row.id,
    sectionName: row.restaurant_menu_sections?.name ?? null,
    name: row.name,
    nameEn: english('name'),
    description: row.description,
    descriptionEn: english('description'),
    priceAmount: amount(row.price_amount),
    lunchPriceAmount: amount(row.lunch_price_amount),
    takeoutPriceAmount: amount(row.takeout_price_amount),
    deliveryPriceAmount: amount(row.delivery_price_amount),
    priceIncludesTax: row.price_includes_tax,
    priceNote: row.price_note,
    isAlcohol: row.is_alcohol,
    allergenStatus: row.allergen_status as MenuExportRow['allergenStatus'],
    allergens: row.allergens,
    mayContain: row.may_contain,
    labels: row.labels,
    isSignature: row.is_signature,
    servingSlots: row.serving_slots as MenuExportRow['servingSlots'],
    isPublished: row.is_published,
    sizes: row.restaurant_menu_item_options.map((option) => ({
      name: option.name,
      priceDelta: Number(option.price_delta_amount),
    })),
  };
}

const pad = (value: number) => String(value).padStart(2, '0');
/** 店の時刻で `2026-12-24 13:05` */
export function dateTimeText(at: Date, timeZone: string): string {
  const { serviceDate, minute } = toServiceTime(at, timeZone, 24);
  return `${serviceDate} ${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
}
/** 営業日の 0:00 からの分。翌日にまたぐ終わりは 25:30 の形になる */
function minuteOn(serviceDate: string, at: Date, timeZone: string): number {
  const local = toServiceTime(at, timeZone, 24);
  const days =
    (Date.parse(local.serviceDate) - Date.parse(serviceDate)) / 86_400_000;
  return days * 1440 + local.minute;
}
