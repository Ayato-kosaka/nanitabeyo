import type {
  CourseLine,
  InboxItem,
  LedgerArea,
  LedgerCourse,
  LedgerRowTable,
  LedgerSeatType,
  LedgerSettings,
  LedgerTable,
  LedgerTableGroup,
  Reservation,
  SeatAssignment,
  ServiceDay,
  StaffSection,
  TableBlock,
  WaitlistEntry,
} from '@shared/domain/ledger/types';
import type {
  CalendarOverride,
  DurationRule,
  ServicePeriod,
} from '@shared/domain/availability';
import { Prisma } from '../../../../shared/prisma/client';

/**
 * #2194 台帳の型（shared/domain/ledger）の項目と、DB の列の対応。
 *
 * 【設計】
 * - 読むのも書くのもこの 1 枚から SQL を作る。項目を足したら、ここに型を書くまで型検査が落ちる。
 * - 時刻は台帳ではエポックミリ秒の数値、DB では timestamptz。変換は SQL の中で行う
 *   （JS の Date を挟むと、1 日 300 件 × 13 列の変換と取り違えが増える）。
 */
type PgType =
  | 'uuid'
  | 'text'
  | 'int'
  | 'bigint'
  | 'real'
  | 'bool'
  | 'date'
  | 'ms'
  | 'json'
  | 'uuid[]'
  | 'text[]'
  | 'int[]';
/** 列の名前は項目の名前から決まる（startMs → start_at）。決まらないものだけ書く */
type Column = PgType | readonly [PgType, string];
type Columns<T> = { readonly [K in keyof T]-?: Column };

const RESERVATIONS: Columns<Reservation> = {
  id: 'uuid',
  code: 'text',
  status: 'text',
  partySize: 'int',
  childCount: 'int',
  startMs: 'ms',
  endMs: 'ms',
  serviceDate: 'date',
  servicePeriodId: 'uuid',
  source: 'text',
  sourceMedia: 'text',
  sourceDishMediaId: 'uuid',
  externalId: 'text',
  entryLinkId: 'uuid',
  referredFromStoreId: 'uuid',
  guestId: 'uuid',
  guestName: 'text',
  guestPhoneE164: ['text', 'guest_phone_e164'],
  guestEmail: 'text',
  guestLanguage: 'text',
  guestRequest: 'text',
  allergies: 'text[]',
  occasion: 'text',
  staffNote: 'text',
  tags: 'text[]',
  answers: 'json',
  riskFlags: 'text[]',
  isPrivateHire: 'bool',
  seatTypeId: 'uuid',
  lockKind: 'text',
  lockReason: 'text',
  isUnassigned: 'bool',
  holdExpiresMs: 'ms',
  requestExpiresMs: 'ms',
  overrideReason: 'text',
  lateMinutes: 'int',
  guestConfirmedMs: 'ms',
  arrivedMs: 'ms',
  seatedMs: 'ms',
  paidMs: 'ms',
  leftMs: 'ms',
  confirmedMs: 'ms',
  cancelledMs: 'ms',
  cancelledBy: 'text',
  cancelReason: 'text',
  billAmount: 'bigint',
  billCurrency: 'text',
  paymentStatus: 'text',
  isDisputed: 'bool',
  takenByStaffId: 'uuid',
  createdByKind: 'text',
  createdById: 'uuid',
  createdMs: 'ms',
  updatedMs: 'ms',
  lockNo: 'int',
};
const TABLE_BLOCKS: Columns<TableBlock> = {
  id: 'uuid',
  tableId: 'uuid',
  startMs: 'ms',
  endMs: 'ms',
  seriesId: 'uuid',
  reason: 'text',
};
/** hasEmail は、連絡先を伏せて返すときだけ付ける値（ledger-reader の hide）。列には無い */
const WAITLIST: Columns<Omit<WaitlistEntry, 'hasEmail'>> = {
  id: 'uuid',
  kind: 'text',
  serviceDate: 'date',
  partySize: 'int',
  desiredFromMs: ['ms', 'desired_from'],
  desiredToMs: ['ms', 'desired_to'],
  guestId: 'uuid',
  guestName: 'text',
  guestPhoneE164: ['text', 'guest_phone_e164'],
  guestEmail: 'text',
  guestLanguage: 'text',
  seatTypeId: 'uuid',
  courseId: 'uuid',
  ticketNo: 'int',
  status: 'text',
  notifiedMs: 'ms',
  offerExpiresMs: 'ms',
  reservationId: 'uuid',
  createdMs: 'ms',
};
const SERVICE_DAYS: Columns<ServiceDay> = {
  id: 'uuid',
  serviceDate: 'date',
  state: 'text',
  frozenMs: 'ms',
  frozenBy: 'uuid',
  reviewedSnapshot: 'json',
  reviewedMs: 'ms',
  reviewedBy: 'uuid',
  closedMs: 'ms',
  report: 'json',
};
const STAFF_SECTIONS: Columns<StaffSection> = {
  id: 'uuid',
  serviceDate: 'date',
  servicePeriodId: 'uuid',
  staffId: 'uuid',
  tableIds: 'uuid[]',
};
const INBOX_ITEMS: Columns<InboxItem> = {
  id: 'uuid',
  kind: 'text',
  reservationId: 'uuid',
  payload: 'json',
  status: 'text',
  handledBy: 'uuid',
  handledName: 'text',
  handledMs: 'ms',
  createdMs: 'ms',
};

const SETTINGS: Columns<LedgerSettings> = {
  defaultDurationMinutes: 'int',
  slotMinutes: 'int',
  turnoverMinutes: 'int',
  dayEndHour: 'int',
  webEnabled: 'bool',
  webPausedUntilMs: ['ms', 'web_paused_until'],
  webConfirmMode: 'text',
  webMinParty: 'int',
  webMaxParty: 'int',
  webLeadMinutes: 'int',
  webMaxDaysAhead: 'int',
  webChangeDeadlineMinutes: 'int',
  holdMinutes: 'int',
  arrivalMaxGroups: 'int',
  arrivalMaxCovers: 'int',
  concurrentMaxCovers: 'int',
  earlyMinPartyDays: 'int',
  holidayRule: 'text',
  offlineWebGuard: 'text',
  offlineMinFreeTables: 'int',
  autoAssignEnabled: 'bool',
  freezeMode: 'text',
  freezeMinutesBeforeOpen: 'int',
  lockMinutesBeforeStart: 'int',
  overrunStepMinutes: 'int',
  autoLeaveMinutesAfterPaid: 'int',
  requestExpireHours: 'int',
  waitlistEnabled: 'bool',
  waitlistOfferMinutes: 'int',
  lateAlertMinutes: 'int',
};

const SEATS: Columns<SeatAssignment> = {
  tableId: 'uuid',
  startMs: 'ms',
  endMs: 'ms',
  isBlocking: 'bool',
  allowOverlap: 'bool',
};
const COURSE_LINES: Columns<CourseLine> = {
  courseId: 'uuid',
  name: 'text',
  quantity: 'int',
  unitAmount: 'bigint',
  currency: 'text',
  note: 'text',
};
const TABLES: Columns<LedgerTable> = {
  id: 'uuid',
  areaId: 'uuid',
  seatTypeId: 'uuid',
  name: 'text',
  minParty: 'int',
  maxParty: 'int',
  earlyMinParty: 'int',
  priority: 'int',
  isShared: 'bool',
  isWebSellable: 'bool',
  isActive: 'bool',
  posX: 'real',
  posY: 'real',
  width: 'real',
  height: 'real',
  rotation: 'real',
  shape: 'text',
  sortOrder: 'int',
};
const AREAS: Columns<LedgerArea> = {
  id: 'uuid',
  name: 'text',
  width: 'int',
  height: 'int',
  sortOrder: 'int',
};
const SEAT_TYPES: Columns<LedgerSeatType> = {
  id: 'uuid',
  name: 'text',
  kind: 'text',
  isWebVisible: 'bool',
  isSmoking: 'bool',
  sortOrder: 'int',
};
const GROUPS: Columns<Omit<LedgerTableGroup, 'tableIds'>> = {
  id: 'uuid',
  name: 'text',
  minParty: 'int',
  maxParty: 'int',
  priority: 'int',
};
const COURSES: Columns<LedgerCourse> = {
  id: 'uuid',
  name: 'text',
  priceAmount: 'bigint',
  priceCurrency: 'text',
  priceUnit: 'text',
  durationMinutes: 'int',
  minParty: 'int',
  maxParty: 'int',
  leadMinutes: 'int',
  cutoffDays: 'int',
  cutoffMinute: 'int',
  dailyLimit: 'int',
  daysOfWeek: 'int[]',
  availableFrom: 'date',
  availableUntil: 'date',
  servicePeriodIds: 'uuid[]',
  seatTypeIds: 'uuid[]',
  isWebVisible: 'bool',
  isActive: 'bool',
  sortOrder: 'int',
};

const PERIODS: Columns<ServicePeriod> = {
  id: 'uuid',
  name: 'text',
  daysOfWeek: 'int[]',
  startMinute: 'int',
  endMinute: 'int',
  lastEntryMinute: 'int',
  isWebOpen: 'bool',
  startMinutes: 'int[]',
};
const OVERRIDES: Columns<CalendarOverride> = {
  kind: 'text',
  startMinute: 'int',
  endMinute: 'int',
  seatTypeId: 'uuid',
};
const DURATION_RULES: Columns<DurationRule> = {
  minParty: 'int',
  maxParty: 'int',
  servicePeriodId: 'uuid',
  durationMinutes: 'int',
  shortMinutes: 'int',
};

export const ROW_COLUMNS: Record<LedgerRowTable, Columns<unknown>> = {
  reservations: RESERVATIONS,
  table_blocks: TABLE_BLOCKS,
  waitlist: WAITLIST,
  service_days: SERVICE_DAYS,
  staff_sections: STAFF_SECTIONS,
  inbox_items: INBOX_ITEMS,
};
export const COLUMNS = {
  settings: SETTINGS,
  seats: SEATS,
  courseLines: COURSE_LINES,
  tables: TABLES,
  areas: AREAS,
  seatTypes: SEAT_TYPES,
  groups: GROUPS,
  courses: COURSES,
  periods: PERIODS,
  overrides: OVERRIDES,
  durationRules: DURATION_RULES,
} satisfies Record<string, object>;

type AnyColumns = Readonly<Record<string, Column>>;

function resolve(
  field: string,
  column: Column,
): { type: PgType; name: string } {
  if (typeof column !== 'string') return { type: column[0], name: column[1] };
  const name = field
    .replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)
    .replace(/_ms$/, '_at');
  return { type: column, name };
}

/** `SELECT` に並べる列。返った JSON は、そのまま台帳の型になる */
export function selectList(columns: object, alias: string): Prisma.Sql {
  return Prisma.raw(
    Object.entries(columns as AnyColumns)
      .map(([field, column]) => {
        const { type, name } = resolve(field, column);
        const source = `${alias}.${name}`;
        return `${type === 'ms' ? `round(extract(epoch from ${source}) * 1000)::bigint` : source} AS "${field}"`;
      })
      .join(', '),
  );
}

export type Cell = { name: Prisma.Sql; value: Prisma.Sql };
/** `INSERT` / `UPDATE` に並べる値。渡された項目だけ */
export function toCells(columns: object, row: object): Cell[] {
  return Object.entries(row).flatMap(([field, value]) => {
    if (value === undefined) return [];
    const column = (columns as AnyColumns)[field];
    if (!column) throw new Error(`LEDGER_COLUMN_UNKNOWN:${field}`);
    const { type, name } = resolve(field, column);
    return [{ name: Prisma.raw(`"${name}"`), value: toSql(type, value) }];
  });
}

function toSql(type: PgType, value: unknown): Prisma.Sql {
  if (value === null) return Prisma.sql`NULL`;
  if (type === 'ms') {
    return Prisma.sql`to_timestamp(${value as number}::double precision / 1000)`;
  }
  if (type === 'json') return Prisma.sql`${JSON.stringify(value)}::jsonb`;
  if (type === 'date') return Prisma.sql`${value as string}::text::date`;
  return Prisma.sql`${value as string}${Prisma.raw(`::${type}`)}`;
}
