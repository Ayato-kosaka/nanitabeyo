import { Injectable } from '@nestjs/common';
import type { pageInput } from '@shared/contracts/common';
import type {
  ReservationDetail,
  ReservationGuest,
  ReservationHistory,
  ReservationHistoryItem,
  ReservationList,
  ReservationListInput,
  ReservationListItem,
} from '@shared/contracts/booking';
import type { BusinessPermission } from '@shared/domain/permissions';
import type { z } from 'zod';
import { Prisma } from '../../../../../shared/prisma/client';
import {
  BusinessException,
  BusinessTransaction,
  notFound,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import {
  hideFromChanges,
  LedgerReader,
  LedgerRepository,
  type ReadReservation,
  toEvent,
} from '../../../core/ledger';
import {
  decodeCursor,
  encodeCursor,
  matchesText,
} from '../guests/guest-search';
import { GuestsService } from '../guests/guests.service';
import {
  type LatestMessages,
  readLatestMessages,
  readMessagesOf,
} from '../messaging/message-record';

type Sql = Prisma.Sql;
const { sql } = Prisma;

/** 1000 分の 1 秒までにそろえて並べる。続きの印（cursor）がミリ秒なので、細かい端数で行が抜けないように */
const msOf = (column: Sql) =>
  sql`floor(extract(epoch FROM ${column}) * 1000)::double precision`;
const ORDERS: Record<
  ReservationListInput['order'],
  { value: Sql; isDescending: boolean }
> = {
  start_asc: { value: msOf(sql`b.start_at`), isDescending: false },
  start_desc: { value: msOf(sql`b.start_at`), isDescending: true },
  created_desc: { value: msOf(sql`b.created_at`), isDescending: true },
};

/**
 * 来店前の確認への回答。予約の日時を変更すると、回答は取り消され、確認は新しい日時で送り直される。
 * 変更前の日時に対する確認（dedupe_key の時刻が異なるもの。reminders.service.ts）は、送信済みとみなさない
 */
const ANSWERS: Record<
  NonNullable<ReservationListInput['guestConfirmation']>,
  Sql
> = {
  confirmed: sql`b.guest_confirmed_at IS NOT NULL`,
  unanswered: sql`b.status = 'confirmed' AND b.guest_confirmed_at IS NULL AND b.start_at > now() AND EXISTS (
    SELECT 1 FROM booking.messages m
    WHERE m.reservation_id = b.id AND m.kind = 'reminder' AND m.status <> 'queued' AND (m.dedupe_key LIKE 'manual:%'
      OR m.dedupe_key = 'reminder:' || b.id || ':' || extract(epoch FROM b.start_at)::bigint))`,
};

/** #2194 日をまたぐ予約の一覧・1 件の詳細・変更の履歴 */
@Injectable()
export class ReservationsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
    private readonly reader: LedgerReader,
    private readonly guests: GuestsService,
  ) {}

  async list(
    store: StoreContext,
    input: ReservationListInput,
  ): Promise<ReservationList> {
    const { db } = this.transaction;
    const { value, isDescending } = ORDERS[input.order];
    const cursor = decodeCursor(input.cursor);
    const compare = isDescending ? sql`<` : sql`>`;
    const direction = isDescending ? sql`DESC` : sql`ASC`;
    const where = [
      sql`b.store_id = ${store.storeId}::uuid`,
      sql`b.service_date BETWEEN ${input.from}::text::date AND ${input.to}::text::date`,
      ...(input.status ? [sql`b.status = ANY(${input.status}::text[])`] : []),
      ...(input.source ? [sql`b.source = ANY(${input.source}::text[])`] : []),
      ...(input.guestId ? [sql`b.guest_id = ${input.guestId}::uuid`] : []),
      ...(input.unassigned === undefined
        ? []
        : [sql`b.is_unassigned = ${input.unassigned}`]),
      ...(input.guestConfirmation ? [ANSWERS[input.guestConfirmation]] : []),
      ...(input.q ? [matches(input.q, store.permissions)] : []),
      ...(cursor
        ? [
            sql`(${value}, b.id) ${compare} (${Number(cursor[0])}::double precision, ${cursor[1]}::uuid)`,
          ]
        : []),
    ];
    const rows = await db.$queryRaw<{ id: string; sort: number }[]>`
      SELECT b.id, ${value} AS sort FROM booking.reservations b
      WHERE ${Prisma.join(where, ' AND ')}
      ORDER BY 2 ${direction}, b.id ${direction} LIMIT ${input.limit + 1}`;
    const page = rows.slice(0, input.limit);
    const found = await this.reader.reservations(
      db,
      store.storeId,
      page.map((row) => row.id),
      store.permissions,
    );
    const [names, latest] = await Promise.all([
      this.tableNames(db, found),
      readLatestMessages(
        db,
        page.map((row) => row.id),
      ),
    ]);
    const last = page.at(-1);
    return {
      items: found.map((row) =>
        toItem(row, names, latest.get(row.reservation.id)),
      ),
      nextCursor:
        rows.length > input.limit && last
          ? encodeCursor([last.sort, last.id])
          : null,
    };
  }

  async detail(store: StoreContext, id: string): Promise<ReservationDetail> {
    // 番号と行を «同じ瞬間の姿» で読む。ずれると、画面が新しい変更の知らせを «もう見た» と捨てる
    const { seq, found, names, takenBy, messages } = await this.transaction.run(
      async (tx) => {
        const [row] = await this.reader.reservations(
          tx,
          store.storeId,
          [id],
          store.permissions,
        );
        if (!row) throw notFound('RESERVATION_NOT_FOUND');
        const staffId = row.reservation.takenByStaffId;
        return {
          seq: await this.ledger.readSeq(tx, store.storeId),
          found: row,
          names: await this.tableNames(tx, [row]),
          takenBy: staffId
            ? await tx.staff.findUnique({
                where: { id: staffId },
                select: { name: true },
              })
            : null,
          messages: await readMessagesOf(tx, id),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
    return {
      ...found,
      tables: tablesOf(found, names),
      guest: await this.guestOf(store, found.reservation.guestId),
      takenByName: takenBy?.name ?? null,
      messages,
      seq,
    };
  }

  /** 消した客・見る権限の無い客は null。予約の詳細は、客が引けなくても開ける */
  private async guestOf(
    store: StoreContext,
    guestId: string | null,
  ): Promise<ReservationGuest | null> {
    if (!guestId || !store.permissions.has('guest:read')) return null;
    try {
      const guest = await this.guests.detail(store, guestId);
      return {
        id: guest.id,
        name: guest.name,
        visitCount: guest.visitCount,
        noShowCount: guest.noShowCount,
        cancelCount: guest.cancelCount,
        lastVisitMs: guest.lastVisitMs,
        isVip: guest.isVip,
        isBlocked: guest.isBlocked,
        tags: guest.tags,
        allergies: guest.allergies,
        note: guest.note,
      };
    } catch (error) {
      if (error instanceof BusinessException && error.getStatus() === 404) {
        return null;
      }
      throw error;
    }
  }

  async events(
    store: StoreContext,
    id: string,
    page: z.output<typeof pageInput>,
  ): Promise<ReservationHistory> {
    const { db } = this.transaction;
    const reservation = await db.reservations.findFirst({
      where: { id, store_id: store.storeId },
      select: { id: true },
    });
    if (!reservation) throw notFound('RESERVATION_NOT_FOUND');
    const before = /^\d{1,18}$/.test(page.cursor ?? '')
      ? { id: { lt: BigInt(page.cursor!) } }
      : {};
    const rows = await db.reservation_events.findMany({
      where: { reservation_id: id, ...before },
      orderBy: { id: 'desc' },
      take: page.limit + 1,
      include: { devices: { select: { name: true } } },
    });
    const items = rows.slice(0, page.limit);
    return {
      items: items.map((row): ReservationHistoryItem => {
        const event = toEvent(row);
        return {
          ...event,
          changes: hideFromChanges(event.changes, store.permissions),
          id: row.id.toString(),
          deviceName: row.devices?.name ?? null,
          recordedMs: row.created_at.getTime(),
        };
      }),
      nextCursor:
        rows.length > page.limit ? items[items.length - 1].id.toString() : null,
    };
  }

  private async tableNames(
    tx: Tx,
    rows: readonly ReadReservation[],
  ): Promise<ReadonlyMap<string, string>> {
    const ids = [
      ...new Set(rows.flatMap((row) => row.seats.map((seat) => seat.tableId))),
    ];
    if (ids.length === 0) return new Map();
    const tables = await tx.tables.findMany({
      where: { id: { in: ids } },
      select: { id: true, name: true },
    });
    return new Map(tables.map(({ id, name }) => [id, name]));
  }
}

/** 番号・氏名・電話のどれかに合う。客を見る権限が無い人は、番号だけで探せる */
function matches(q: string, permissions: ReadonlySet<BusinessPermission>): Sql {
  const code = q.normalize('NFKC').toUpperCase().replace(/[\s-]/g, '');
  const isCode = /^[0-9A-Z]{3,12}$/.test(code);
  const byCode = isCode ? sql`replace(b.code, '-', '') = ${code}` : sql`false`;
  if (!permissions.has('guest:read')) return byCode;
  // 顧客の検索と同じ比べ方（かな・全角・異体字の差を消す）を、予約に書かれた客の欄に当てる
  return sql`(${byCode} OR EXISTS (
    SELECT 1 FROM (SELECT b.guest_name AS name, NULL::text AS name_kana, NULL::text AS company,
      b.guest_email AS email, b.guest_phone_e164 AS phone_e164) g
    WHERE ${matchesText(q, permissions.has('guest:read_contact'))}))`;
}

const tablesOf = (row: ReadReservation, names: ReadonlyMap<string, string>) =>
  row.seats.map(({ tableId }) => ({
    id: tableId,
    name: names.get(tableId) ?? '',
  }));

function toItem(
  row: ReadReservation,
  names: ReadonlyMap<string, string>,
  latest: LatestMessages | undefined,
): ReservationListItem {
  const r = row.reservation;
  return {
    id: r.id,
    code: r.code,
    status: r.status,
    partySize: r.partySize,
    childCount: r.childCount,
    startMs: r.startMs,
    endMs: r.endMs,
    serviceDate: r.serviceDate,
    source: r.source,
    sourceMedia: r.sourceMedia,
    guestId: r.guestId,
    guestName: r.guestName,
    guestPhoneE164: r.guestPhoneE164,
    allergies: r.allergies,
    occasion: r.occasion,
    tags: r.tags,
    isPrivateHire: r.isPrivateHire,
    isUnassigned: r.isUnassigned,
    paymentStatus: r.paymentStatus,
    createdMs: r.createdMs,
    guestConfirmedMs: r.guestConfirmedMs,
    tables: tablesOf(row, names),
    courseNames: row.courses.map((line) => line.name),
    lastMessage: latest?.last ?? null,
    reminder: latest?.reminder ?? null,
  };
}
