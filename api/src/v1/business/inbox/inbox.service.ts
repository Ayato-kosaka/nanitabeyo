import { Injectable } from '@nestjs/common';
import type {
  InboxEntry,
  InboxList,
  InboxListInput,
  InboxReservation,
  InboxWaiting,
  MergeReservationsInput,
} from '@shared/contracts/inbox';
import type {
  LedgerCommand,
  ReservationChanges,
} from '@shared/domain/ledger/commands';
import { type Draft, isSame } from '@shared/domain/ledger/draft';
import { reconcileAll } from '@shared/domain/ledger/merge';
import { mergedReason, readMerged } from '@shared/domain/ledger/merged';
import type {
  CourseLine,
  InboxItem,
  LedgerState,
  Reservation,
} from '@shared/domain/ledger/types';
import { cutText } from '@shared/domain/storableText';
import type { Prisma } from '../../../../../shared/prisma/client';
import {
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
} from '../../../core/business';
import { uuidFrom } from '../../../core/business/content-hash';
import {
  LedgerRepository,
  LedgerWriter,
  type LedgerWriteInput,
} from '../../../core/ledger';

const RESERVATION = {
  id: true,
  code: true,
  status: true,
  lock_no: true,
  service_date: true,
  start_at: true,
  party_size: true,
  source: true,
  source_media: true,
  guest_id: true,
  guest_name: true,
  guest_phone_e164: true,
  guest_request: true,
  allergies: true,
  occasion: true,
  request_expires_at: true,
  reservation_tables: { select: { tables: { select: { name: true } } } },
  reservation_courses: { select: { name: true }, orderBy: { id: 'asc' } },
} satisfies Prisma.reservationsSelect;
type Row = Prisma.reservationsGetPayload<{ select: typeof RESERVATION }>;

/** #2194 受信箱を読む・担当を決める・二重の予約を 1 件にする */
@Injectable()
export class InboxService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
    private readonly writer: LedgerWriter,
  ) {}

  async list(store: StoreContext, input: InboxListInput): Promise<InboxList> {
    const { db } = this.transaction;
    const { storeId } = store;
    const [rows, counts] = await Promise.all([
      db.inbox_items.findMany({
        where: {
          store_id: storeId,
          status: input.status,
          ...(input.kind ? { kind: { in: input.kind } } : {}),
          ...(input.assigneeStaffId
            ? { assignee_staff_id: input.assigneeStaffId }
            : {}),
        },
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
        take: input.limit + 1,
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
      }),
      db.inbox_items.groupBy({
        by: ['kind'],
        where: { store_id: storeId, status: 'open' },
        _count: { _all: true },
      }),
    ]);
    const page = rows.slice(0, input.limit);
    const idsIn = (payload: Prisma.JsonValue, key: string): string[] => {
      const value = (payload as Record<string, unknown> | null)?.[key];
      return Array.isArray(value) ? (value as string[]) : [];
    };
    const [reservations, waiting, staff] = await Promise.all([
      db.reservations.findMany({
        where: {
          store_id: storeId,
          id: {
            in: page.flatMap((row) => [
              ...(row.reservation_id ? [row.reservation_id] : []),
              ...idsIn(row.payload, 'reservationIds'),
            ]),
          },
        },
        select: RESERVATION,
      }),
      db.waitlist.findMany({
        where: {
          store_id: storeId,
          id: { in: page.flatMap((row) => idsIn(row.payload, 'waitlistIds')) },
        },
      }),
      db.staff.findMany({
        where: {
          store_id: storeId,
          id: { in: page.flatMap((row) => row.assignee_staff_id ?? []) },
        },
        select: { id: true, name: true },
      }),
    ]);
    const byId = new Map(
      reservations.map((row) => [row.id, toReservation(row, store)]),
    );
    const waitingById = new Map(
      waiting.map((row): [string, InboxWaiting] => [
        row.id,
        {
          id: row.id,
          status: row.status as InboxWaiting['status'],
          guestName: store.permissions.has('guest:read') ? row.guest_name : '',
          partySize: row.party_size,
          serviceDate: dateOf(row.service_date),
          desiredFromMs: row.desired_from?.getTime() ?? null,
          desiredToMs: row.desired_to?.getTime() ?? null,
          offerExpiresMs: row.offer_expires_at?.getTime() ?? null,
        },
      ]),
    );
    const pick = <T>(map: ReadonlyMap<string, T>, ids: readonly string[]) =>
      ids.flatMap((id) => map.get(id) ?? []);
    return {
      items: page.map(
        (row): InboxEntry => ({
          id: row.id,
          kind: row.kind as InboxItem['kind'],
          payload: (row.payload ?? {}) as InboxItem['payload'],
          reservationId: row.reservation_id,
          status: row.status as InboxItem['status'],
          handledBy: row.handled_by,
          handledName: row.handled_name,
          handledMs: row.handled_at?.getTime() ?? null,
          createdMs: row.created_at.getTime(),
          assignee:
            staff.find(({ id }) => id === row.assignee_staff_id) ?? null,
          reservation: byId.get(row.reservation_id ?? '') ?? null,
          others: pick(
            byId,
            idsIn(row.payload, 'reservationIds').filter(
              (id) => id !== row.reservation_id,
            ),
          ),
          waiting: pick(waitingById, idsIn(row.payload, 'waitlistIds')),
        }),
      ),
      nextCursor: rows.length > input.limit ? (page.at(-1)?.id ?? null) : null,
      openCounts: Object.fromEntries(
        counts.map((row) => [row.kind, row._count._all]),
      ),
    };
  }

  async assign(
    { storeId }: StoreContext,
    id: string,
    staffId: string | null,
  ): Promise<void> {
    const seq = await this.transaction.run(async (tx) => {
      const current = await this.ledger.lockStore(tx, storeId);
      if (staffId) {
        const person = await tx.staff.findFirst({
          where: { id: staffId, store_id: storeId, is_active: true },
          select: { id: true },
        });
        if (!person) throw notFound('NOT_FOUND');
      }
      const { count } = await tx.inbox_items.updateMany({
        where: { id, store_id: storeId },
        data: { assignee_staff_id: staffId },
      });
      if (count === 0) throw notFound('NOT_FOUND');
      return this.ledger.writeChangeLog(tx, storeId, current, [
        { entity: 'inbox', entityId: id, op: 'upsert', serviceDate: null },
      ]);
    });
    this.writer.announce(storeId, seq);
  }

  /**
   * 二重に入った予約を 1 件にする。残すほうに、もう片方にしか無い情報を足してから取り消す。
   *
   * 【設計】足すことと取り消すことは、1 つのトランザクションで行う（#2393 分けると、間に店舗が変更して断ったときに、
   * 足した内容だけが残る）。履歴のまとまりは別にする（«何が起きたか» がそのまま残り、1 つずつ元に戻せる）。
   * 知らせを閉じる前に落ちても、同じ requestId の送り直しで続きから進む。
   *
   * #2393 読んだ後に店舗が変更した予約には書かず、`EDITED_BY_OTHERS` で再確認を求める。確かめるのは、店の行のロックの
   * 中とする。書き込みの鍵には読んだ版を入れる（確認した後の送り直しが、前の内容と食い違わないように）。
   * #2405 画面に表示してから «統合する» を押すまでの間の変更も同じ。表示した版を受け取り、その後の履歴から確かめる。
   */
  async merge(
    { storeId }: StoreContext,
    itemId: string,
    input: MergeReservationsInput,
  ): Promise<void> {
    const { db } = this.transaction;
    const { keepId, dropId, requestId } = input;
    const [item, rows] = await Promise.all([
      db.inbox_items.findFirst({ where: { id: itemId, store_id: storeId } }),
      this.readBookings(storeId, [keepId, dropId]),
    ]);
    const keep = rows.find(({ id }) => id === keepId);
    const drop = rows.find(({ id }) => id === dropId);
    if (!item || !keep || !drop || keepId === dropId) {
      throw notFound('RESERVATION_NOT_FOUND');
    }
    const isActive = ({ status }: typeof keep) =>
      ['requested', 'confirmed'].includes(status);
    const isDone = readMerged(drop.cancelReason) !== null;
    if (!isActive(keep) || (!isActive(drop) && !isDone)) {
      throw conflict('RESERVATION_NOT_MERGEABLE');
    }
    // お金の動いた予約は、片付けのついでに取り消さない（返金は決済の画面で確かめてから）
    if (drop.paymentStatus !== 'none') {
      throw conflict('RESERVATION_NOT_MERGEABLE');
    }
    const keyOf = (type: LedgerCommand['type']) =>
      uuidFrom(requestId, type, String(keep.lockNo), String(drop.lockNo));
    const write = async (
      serviceDate: string,
      command: LedgerCommand,
      extra: Pick<LedgerWriteInput, 'judge' | 'reservationIds'> = {},
    ) => {
      const result = await this.writer.write({
        storeId,
        mutationId: keyOf(command.type),
        serviceDate,
        command,
        channel: 'staff',
        ...extra,
      });
      if (result.outcome === 'rejected') {
        throw conflict('RESERVATION_NOT_MERGEABLE');
      }
    };
    if (!isDone) {
      const isStale =
        (await this.isEditedSince(keep, input.keepLockNo)) ||
        (await this.isEditedSince(drop, input.dropLockNo));
      if (isStale) throw conflict('EDITED_BY_OTHERS');
      const changes = joined(keep, drop);
      // コースの名前と料金は、予約を受けたときのまま引き継ぐ。コースから組み立て直すと、受付の締切などで断られる
      const inherit =
        keep.courseLines.length === 0 && drop.courseLines.length > 0
          ? [(draft: Draft) => draft.setCourseLines(keepId, drop.courseLines)]
          : [];
      const cancel: LedgerCommand = {
        type: 'reservation.action',
        id: dropId,
        action: 'cancel',
        cancelledBy: 'system',
        cancelReason: mergedReason(keep),
      };
      // 空いた席を «空きを待つ客» に案内するので、取り消すほうの日の台帳で行う
      await write(drop.serviceDate, cancel, {
        reservationIds: [keepId],
        judge: async (tx, state, ctx) => {
          for (const seen of [keep, drop]) {
            if (await this.isEdited(tx, state, seen)) {
              throw conflict('EDITED_BY_OTHERS');
            }
          }
          const done = reconcileAll(
            state,
            [
              ...inherit,
              ...(Object.keys(changes).length > 0
                ? [{ type: 'reservation.update', id: keepId, changes } as const]
                : []),
              cancel,
            ],
            ctx,
          );
          if (!done.decision.ok) return done;
          const events = done.decision.events.map((event) =>
            event.entityId === keepId
              ? { ...event, batchId: keyOf('reservation.update') }
              : event,
          );
          return { ...done, decision: { ...done.decision, events } };
        },
      });
    }
    if (item.status === 'open') {
      await write(keep.serviceDate, { type: 'inbox.resolve', id: itemId });
    }
  }

  /** 予約とコース。#2393 別々の時点の内容を組にすると、間に入った変更を見落とすので、同じ瞬間の姿で読む */
  private async readBookings(
    storeId: string,
    ids: readonly string[],
  ): Promise<Booking[]> {
    const rows = await this.transaction.run(
      (tx) => this.ledger.readReservations(tx, storeId, ids),
      { isolationLevel: 'RepeatableRead' },
    );
    const courses = new Map(
      rows.flatMap((op) =>
        op.table === 'reservation_courses' ? [[op.reservationId, op.rows]] : [],
      ),
    );
    return rows.flatMap((op) =>
      op.table === 'reservations' && op.op === 'insert'
        ? [{ ...op.row, courseLines: courses.get(op.row.id) ?? [] }]
        : [],
    );
  }

  /** 画面に表示した版の後に、店舗が内容を変えたか。版が 1 つ進むたびに、履歴が 1 件増える */
  private async isEditedSince(
    { id, lockNo }: Booking,
    shownLockNo: number,
  ): Promise<boolean> {
    if (lockNo === shownLockNo) return false;
    const changes = Math.max(0, lockNo - shownLockNo);
    const events = await this.ledger.readHistory(this.transaction.db, id, {
      changes,
    });
    return (
      events.length !== changes ||
      events.some(({ actor, changes: fields }) =>
        Object.keys(fields).some((field) =>
          // 顧客の自動の結び付けは、店舗の変更に数えない
          field === 'guestId'
            ? actor.kind !== 'system'
            : field !== 'seats' && !NOT_CONTENT.has(field),
        ),
      )
    );
  }

  /** 読んだ後に店舗が内容を変えたか。顧客の自動の結び付けと自動配席は、店舗の変更に数えない */
  private async isEdited(
    tx: Tx,
    { reservations, courseLines }: LedgerState,
    seen: Booking,
  ): Promise<boolean> {
    const row = reservations[seen.id];
    if (!row) return true;
    if (row.lockNo === seen.lockNo) return false;
    const now: Booking = { ...row, courseLines: courseLines[seen.id] ?? [] };
    const isChanged = (Object.keys(seen) as (keyof Booking)[]).some(
      (key) => !NOT_CONTENT.has(key) && !isSame(seen[key], now[key]),
    );
    if (isChanged || now.guestId === seen.guestId) return isChanged;
    const actor = await this.ledger.readLastActor(tx, seen.id, 'guestId');
    return actor?.kind !== 'system';
  }
}

/** 店舗の操作が無くても変わる項目。卓の移動でも版は進むが、まとめる内容は変わらない */
const NOT_CONTENT: ReadonlySet<string> = new Set([
  'lockNo',
  'updatedMs',
  'guestId',
  'isUnassigned',
]);
type Booking = Reservation & { courseLines: readonly CourseLine[] };
/** 残すほうに無い情報だけを足す。アレルギーは両方を合わせる */
function joined(keep: Reservation, drop: Reservation): ReservationChanges {
  const lines = (a: string | null, b: string | null) =>
    a && b && !a.includes(b) ? cutText(`${a}\n${b}`, 2000) : (a ?? b);
  const both = (a: readonly string[], b: readonly string[]) => [
    ...new Set([...a, ...b]),
  ];
  const next: ReservationChanges = {
    guestName: keep.guestName ?? drop.guestName,
    guestPhoneE164: keep.guestPhoneE164 ?? drop.guestPhoneE164,
    guestEmail: keep.guestEmail ?? drop.guestEmail,
    guestRequest: lines(keep.guestRequest, drop.guestRequest),
    staffNote: lines(keep.staffNote, drop.staffNote),
    occasion: keep.occasion ?? drop.occasion,
    allergies: both(keep.allergies, drop.allergies),
    tags: both(keep.tags, drop.tags),
  };
  return Object.fromEntries(
    Object.entries(next).filter(
      ([key, value]) =>
        JSON.stringify(value) !==
        JSON.stringify(keep[key as keyof Reservation]),
    ),
  );
}

const dateOf = (date: Date) => date.toISOString().slice(0, 10);

function toReservation(
  row: Row,
  { permissions }: StoreContext,
): InboxReservation {
  const canRead = permissions.has('guest:read');
  const canReadContact = permissions.has('guest:read_contact');
  const canReadSensitive = permissions.has('guest:read_sensitive');
  return {
    id: row.id,
    code: row.code,
    status: row.status as InboxReservation['status'],
    lockNo: row.lock_no,
    serviceDate: dateOf(row.service_date),
    startMs: row.start_at.getTime(),
    partySize: row.party_size,
    source: row.source as InboxReservation['source'],
    sourceMedia: row.source_media,
    guestName: canRead ? row.guest_name : null,
    guestId: canRead ? row.guest_id : null,
    guestPhoneE164: canReadContact ? row.guest_phone_e164 : null,
    guestRequest: canReadSensitive ? row.guest_request : null,
    allergies: canReadSensitive ? row.allergies : [],
    occasion: canReadSensitive ? row.occasion : null,
    tables: row.reservation_tables.map(({ tables }) => tables.name),
    courses: row.reservation_courses.map(({ name }) => name),
    requestExpiresMs: row.request_expires_at?.getTime() ?? null,
  };
}
