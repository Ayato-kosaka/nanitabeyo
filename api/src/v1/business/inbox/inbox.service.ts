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
import { isSame } from '@shared/domain/ledger/draft';
import { reconcile } from '@shared/domain/ledger/merge';
import type { InboxItem } from '@shared/domain/ledger/types';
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
import { LedgerRepository, LedgerWriter } from '../../../core/ledger';
import { MERGED_REASON } from '../messaging/message-choice';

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
   * 【設計】台帳の操作 3 つに分けて送る（履歴に «何が起きたか» がそのまま残り、1 つずつ元に戻せる）。
   * 途中で落ちても、同じ requestId の送り直しで続きから進む。
   *
   * #2393 読んだ後に店舗が変更した予約には書かず、`EDITED_BY_OTHERS` で再確認を求める。確かめるのは、どの書き込みも
   * 店の行のロックの中とする。書き込みの鍵には読んだ版を入れる（確認した後の送り直しが、前の内容と食い違わないように）。
   */
  async merge(
    { storeId }: StoreContext,
    itemId: string,
    { keepId, dropId, requestId }: MergeReservationsInput,
  ): Promise<void> {
    const { db } = this.transaction;
    const [item, rows] = await Promise.all([
      db.inbox_items.findFirst({ where: { id: itemId, store_id: storeId } }),
      this.ledger.readRows(db, storeId, 'reservations', [keepId, dropId]),
    ]);
    const keep = rows.find(({ id }) => id === keepId);
    const drop = rows.find(({ id }) => id === dropId);
    if (!item || !keep || !drop || keepId === dropId) {
      throw notFound('RESERVATION_NOT_FOUND');
    }
    const isActive = ({ status }: typeof keep) =>
      ['requested', 'confirmed'].includes(status);
    const isDone = drop.cancelReason === MERGED_REASON;
    if (!isActive(keep) || (!isActive(drop) && !isDone)) {
      throw conflict('RESERVATION_NOT_MERGEABLE');
    }
    // お金の動いた予約は、片付けのついでに取り消さない（返金は決済の画面で確かめてから）
    if (drop.paymentStatus !== 'none') {
      throw conflict('RESERVATION_NOT_MERGEABLE');
    }
    const write = async (
      serviceDate: string,
      command: LedgerCommand,
      isStale?: (tx: Tx) => Promise<boolean>,
    ) => {
      const result = await this.writer.write({
        storeId,
        mutationId: uuidFrom(
          requestId,
          command.type,
          String(keep.lockNo),
          String(drop.lockNo),
        ),
        serviceDate,
        command,
        channel: 'staff',
        judge:
          isStale &&
          (async (tx, state, ctx) => {
            if (await isStale(tx)) throw conflict('EDITED_BY_OTHERS');
            return reconcile(state, command, ctx);
          }),
      });
      if (result.outcome === 'rejected') {
        throw conflict('RESERVATION_NOT_MERGEABLE');
      }
    };
    const changes = joined(keep, drop);
    if (!isDone && Object.keys(changes).length > 0) {
      await write(
        keep.serviceDate,
        { type: 'reservation.update', id: keepId, changes },
        async (tx) =>
          (await this.isEdited(tx, storeId, keep)) ||
          (await this.isEdited(tx, storeId, drop)),
      );
    }
    if (!isDone) {
      await write(
        drop.serviceDate,
        {
          type: 'reservation.action',
          id: dropId,
          action: 'cancel',
          cancelledBy: 'system',
          cancelReason: MERGED_REASON,
        },
        // 残すほうは、上で書き足した姿のままか
        async (tx) =>
          (await this.isEdited(tx, storeId, drop)) ||
          (await this.isEdited(tx, storeId, { ...keep, ...changes })),
      );
    }
    if (item.status === 'open') {
      await write(keep.serviceDate, { type: 'inbox.resolve', id: itemId });
    }
  }

  /** 読んだ後に店舗が内容を変えたか。顧客の自動の結び付けと自動配席は、店舗の変更に数えない */
  private async isEdited(
    tx: Tx,
    storeId: string,
    seen: Reservation,
  ): Promise<boolean> {
    const [now] = await this.ledger.readRows(tx, storeId, 'reservations', [
      seen.id,
    ]);
    if (!now) return true;
    if (now.lockNo === seen.lockNo) return false;
    const isChanged = (Object.keys(seen) as (keyof Reservation)[]).some(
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
type Reservation = Awaited<
  ReturnType<typeof LedgerRepository.prototype.readRows<'reservations'>>
>[number];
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
