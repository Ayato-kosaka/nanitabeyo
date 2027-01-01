import {
  type ExistingReservation,
  type ImportedReservation,
  withoutEditedReservation,
} from '@shared/domain/import';
import { toInstant } from '@shared/domain/serviceDate';
import { cutText } from '@shared/domain/storableText';
import type { Tx } from '../../../../core/business';
import type { LedgerRepository } from '../../../../core/ledger';
import {
  type Applied,
  guestIdOf,
  type ImportStore,
  isoDate,
  type RunningJob,
  type WriteAction,
} from './import-rows';

const MINUTE = 60_000;
const DAY = 86_400_000;
const STATUS: Readonly<Record<string, ImportedReservation['status']>> = {
  requested: 'confirmed',
  confirmed: 'confirmed',
  seated: 'left',
  paid: 'left',
  left: 'left',
  cancelled: 'cancelled',
  no_show: 'no_show',
};

/** 台帳にある予約を、取り込みの形で読む。取り消した予約も渡す（同じ予約をもう一度作らないため） */
export async function readReservations(
  db: Tx,
  store: ImportStore,
  where:
    | { ids: readonly string[] }
    | {
        rows: readonly ImportedReservation[];
        previousIds: readonly string[];
      },
): Promise<ExistingReservation[]> {
  const rows = await db.reservations.findMany({
    where: {
      store_id: store.storeId,
      status: { notIn: ['hold', 'deleted'] },
      ...('ids' in where ? { id: { in: [...where.ids] } } : around(where)),
    },
    include: {
      reservation_courses: { orderBy: { id: 'asc' } },
      reservation_tables: { select: { table_id: true } },
    },
  });
  const midnights = new Map<string, number>();
  const midnightOf = (serviceDate: string) => {
    const known = midnights.get(serviceDate);
    if (known !== undefined) return known;
    const at = toInstant(serviceDate, 0, store.timezone).getTime();
    midnights.set(serviceDate, at);
    return at;
  };
  return rows.map((row) => {
    const serviceDate = isoDate(row.service_date)!;
    const startMs = row.start_at.getTime();
    return {
      id: row.id,
      source: row.source,
      code: row.code,
      guestId: row.guest_id,
      externalId: row.external_id ?? '',
      serviceDate,
      startMinute: Math.round((startMs - midnightOf(serviceDate)) / MINUTE),
      startMs,
      durationMinutes: Math.round((row.end_at.getTime() - startMs) / MINUTE),
      partySize: row.party_size,
      childCount: row.child_count,
      status: STATUS[row.status] ?? 'confirmed',
      guestName: row.guest_name,
      guestNameKana: null,
      guestCompany: null,
      guestPhoneE164: row.guest_phone_e164,
      guestEmail: row.guest_email,
      allergies: row.allergies,
      guestRequest: row.guest_request,
      staffNote: row.staff_note,
      occasion: row.occasion,
      tags: row.tags,
      courses: row.reservation_courses.map((line) => ({
        courseId: line.course_id,
        name: line.name,
        quantity: line.quantity,
        unitAmount: line.unit_amount === null ? null : Number(line.unit_amount),
      })),
      tableIds: row.reservation_tables.map((line) => line.table_id),
      sourceMedia: row.source_media,
      billAmount: row.bill_amount === null ? null : Number(row.bill_amount),
      receivedAtMs: row.created_at.getTime(),
    };
  });
}

export type ReservationUpdate = Extract<
  WriteAction<ImportedReservation>,
  { type: 'update' }
>;
/** 顧客を決めるために使う項目。1 つでも店舗が変更していれば、ファイルから決めた顧客を結び付けない */
const GUEST_KEYS: readonly string[] = [
  'guestName',
  'guestPhoneE164',
  'guestEmail',
];

/**
 * #2393 行を書き込む直前の予約（`now`）と見比べ、確認の画面を開いた後に店舗が変更した項目と顧客を、更新から外す。
 * 比べてから書くまでに店舗が保存しないように、店の行のロックの中で呼ぶ。
 * 自動配席・顧客の自動の結び付けは店舗の変更ではないので、確認のときのままとみなす
 */
export async function withoutStoreEdits(
  tx: Tx,
  ledger: LedgerRepository,
  job: RunningJob,
  action: ReservationUpdate,
  now: ExistingReservation,
): Promise<{
  patch: Partial<ImportedReservation>;
  guestId: string | null;
  applied: Applied;
}> {
  const isAutoSeated =
    action.patch.tableIds !== undefined &&
    (await ledger.readLastActor(tx, now.id, 'seats'))?.kind === 'auto_assign';
  const { patch, before, edited } = withoutEditedReservation(
    action,
    isAutoSeated ? { ...now, tableIds: action.before.tableIds ?? [] } : now,
  );
  const wanted = guestIdOf(job, action.rowNo);
  const seen = job.plan.guestsBefore?.[action.rowNo];
  const isGuestEdited =
    wanted !== null &&
    seen !== undefined &&
    seen !== now.guestId &&
    (await ledger.readLastActor(tx, now.id, 'guestId'))?.kind !== 'system';
  const isContactEdited = edited.some((field) => GUEST_KEYS.includes(field));
  return {
    patch,
    guestId: isGuestEdited || isContactEdited ? null : wanted,
    applied: {
      patch,
      before,
      kept: [...edited, ...(isGuestEdited ? ['guestId'] : [])],
    },
  };
}

/** ファイルの期間の予約と、ファイルに番号がある予約 */
function around({
  rows,
  previousIds,
}: {
  rows: readonly ImportedReservation[];
  previousIds: readonly string[];
}) {
  let [first, last] = [Infinity, -Infinity];
  for (const row of rows) {
    const day = Date.parse(row.serviceDate);
    first = Math.min(first, day);
    last = Math.max(last, day);
  }
  const numbers = [...new Set(rows.map((row) => row.externalId))];
  return {
    OR: [
      ...(rows.length > 0
        ? [
            {
              service_date: {
                gte: new Date(first - DAY),
                lte: new Date(last + DAY),
              },
            },
          ]
        : []),
      // 1 つの問い合わせに渡せる値の数に上限があるため、分けて渡す
      ...inBatches(numbers).flatMap((batch) => [
        { external_id: { in: batch } },
        { code: { in: batch } },
      ]),
      ...inBatches(previousIds).map((batch) => ({ id: { in: batch } })),
    ],
  };
}
const inBatches = (values: readonly string[]): string[][] =>
  Array.from({ length: Math.ceil(values.length / 5_000) }, (_, index) =>
    values.slice(index * 5_000, (index + 1) * 5_000),
  );

/** コースの一覧に無いコースは、名前を店舗のメモに残す */
export function toStaffNote(record: ImportedReservation): string | null {
  const unknown = record.courses.filter((course) => course.courseId === null);
  const lines = [
    record.staffNote,
    ...unknown.map((course) => `コース: ${course.name} × ${course.quantity}`),
    record.guestNameKana ? `読み: ${record.guestNameKana}` : null,
    record.guestCompany ? `会社: ${record.guestCompany}` : null,
  ].filter((line) => line !== null && line !== '');
  return lines.length > 0 ? cutText(lines.join('\n'), 2_000) : null;
}
