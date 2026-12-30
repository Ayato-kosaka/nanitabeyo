import { Injectable } from '@nestjs/common';
import type { ChangesPage, Snapshot } from '@shared/contracts/ledger';
import {
  hiddenFieldsOf,
  RESERVATION_GUEST_FIELDS,
} from '@shared/domain/guestFields';
import {
  type CourseLine,
  LOST_FIELD,
  type LedgerEvent,
  type LedgerRowTable,
  type LedgerState,
  type PatchOp,
  type Reservation,
  type SeatAssignment,
  type WaitlistEntry,
} from '@shared/domain/ledger/types';
import type { BusinessPermission } from '@shared/domain/permissions';
import { BusinessTransaction, type Tx } from '../business/business-transaction';
import { type ChangeRow, LedgerRepository } from './ledger.repository';

type Permissions = ReadonlySet<BusinessPermission>;

export type ReadReservation = {
  reservation: Reservation;
  seats: readonly SeatAssignment[];
  courses: readonly CourseLine[];
};

const PAGE = 500;
/** これより離れていたら、続きを当てるより 1 日ぶんを取り直すほうが軽い */
const MAX_GAP = 2_000;
/** 変わったら 1 日ぶんを取り直す物。1 行の変更として当てられない（卓が減ると予約の見え方も変わる） */
const STRUCTURE = new Set(['table', 'course']);
/** 変わった物 → 台帳の行。ここに無い物（客・メモ・POS の伝票）は、それぞれの画面が別に読む */
const ROWS_OF: Record<string, readonly LedgerRowTable[]> = {
  table_block: ['table_blocks'],
  waitlist: ['waitlist'],
  inbox: ['inbox_items'],
  day: ['service_days', 'staff_sections'],
};

/** #2194 台帳の読み取り。画面・AI・外部のシステムが同じものを読む */
@Injectable()
export class LedgerReader {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
  ) {}

  /** 1 日ぶんの台帳と、その時点の番号 */
  async snapshot(
    storeId: string,
    serviceDate: string,
    permissions: Permissions,
  ): Promise<Snapshot> {
    const state = await this.atOnce(async (tx) =>
      this.ledger.loadState(
        tx,
        storeId,
        serviceDate,
        await this.ledger.readSeq(tx, storeId),
      ),
    );
    return {
      state: hideFromState(state, permissions),
      serverTimeMs: Date.now(),
    };
  }

  /**
   * `since` より後に変わった物の «いまの姿»。
   *
   * 【設計】変更の中身は保存しない（番号と ID だけ）。何回変わった行でも最新を 1 回だけ返すので、
   * 長く切れていた端末ほど得をする。無くなった行は delete で返す。
   */
  async changes(
    storeId: string,
    since: number,
    permissions: Permissions,
  ): Promise<ChangesPage> {
    // ほとんどの呼び出しは «変わっていない»。その間は表 1 行の読み取りだけで返す
    const current = await this.ledger.readSeq(this.transaction.db, storeId);
    if (current === since) return page(since, false, []);
    // 番号が戻るのは DB を控えから戻したとき。端末の写しは信用できない
    if (since > current || current - since > MAX_GAP) return { reset: true };

    return this.atOnce(async (tx) => {
      const log = await this.ledger.readChangeLog(tx, storeId, since, PAGE);
      const isBroken = log.length === 0 || log[0].seq !== since + 1;
      if (isBroken || log.some((row) => STRUCTURE.has(row.entity))) {
        return { reset: true };
      }
      const seq = log[log.length - 1].seq;
      const patch = await this.currentRows(tx, storeId, log);
      return page(
        seq,
        log.length === PAGE,
        patch.map((op) => hideFromPatch(op, permissions)),
      );
    });
  }

  /** 予約を ID で引く（日をまたぐ一覧・1 件の詳細）。並びは ids のまま。他店の予約は入らない */
  async reservations(
    tx: Tx,
    storeId: string,
    ids: readonly string[],
    permissions: Permissions,
  ): Promise<ReadReservation[]> {
    const found = new Map<string, ReadReservation>();
    for (const op of await this.ledger.readReservations(tx, storeId, ids)) {
      if (op.table === 'reservations' && op.op === 'insert') {
        const reservation = hide(op.row, hiddenFields(permissions));
        found.set(op.row.id, { reservation, seats: [], courses: [] });
      } else if (op.table === 'reservation_tables') {
        found.get(op.reservationId)!.seats = op.rows;
      } else if (op.table === 'reservation_courses') {
        found.get(op.reservationId)!.courses = op.rows;
      }
    }
    return ids.flatMap((id) => found.get(id) ?? []);
  }

  private async currentRows(
    tx: Tx,
    storeId: string,
    log: readonly ChangeRow[],
  ): Promise<PatchOp[]> {
    const idsOf = (entity: string) => [
      ...new Set(
        log.filter((row) => row.entity === entity).map((row) => row.entityId),
      ),
    ];
    const reservationIds = idsOf('reservation');
    const patch = await this.ledger.readReservations(
      tx,
      storeId,
      reservationIds,
    );
    const found = new Set(
      patch.flatMap((op) => (op.op === 'insert' ? [op.row.id] : [])),
    );
    for (const id of reservationIds) {
      if (!found.has(id))
        patch.push({ table: 'reservations', op: 'delete', id });
    }
    for (const [entity, tables] of Object.entries(ROWS_OF)) {
      const ids = idsOf(entity);
      for (const table of tables) {
        const rows = await this.ledger.readRows(tx, storeId, table, ids);
        const alive = new Set(rows.map((row) => row.id));
        patch.push(
          ...rows.map((row) => ({ table, op: 'insert', row }) as PatchOp),
          ...ids
            .filter((id) => !alive.has(id))
            .map((id) => ({ table, op: 'delete', id }) as PatchOp),
        );
      }
    }
    if (log.some((row) => row.entity === 'settings')) {
      const { settings } = await this.ledger.readHead(tx, storeId);
      patch.push({ table: 'store_settings', op: 'update', set: settings });
    }
    return patch;
  }

  /** 番号と行が «同じ瞬間の姿» になるように読む。ずれると、変更を 1 件取りこぼす */
  private atOnce<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.transaction.run(work, { isolationLevel: 'RepeatableRead' });
  }
}

const page = (
  seq: number,
  hasMore: boolean,
  patch: PatchOp[],
): ChangesPage => ({
  reset: false,
  seq,
  hasMore,
  changes: patch.length > 0 ? [{ seq, patch }] : [],
  serverTimeMs: Date.now(),
});

// ---- 見てよい人にだけ見せる ----

type Guest = Partial<Reservation> & Partial<WaitlistEntry>;

/** 見せない項目の代わりの値。ここに無い項目は null */
const EMPTY: Guest = { allergies: [], answers: {}, riskFlags: [] };
/** この人に見せない項目と、その代わりの値。PIN を入れる前の共用端末は連絡先もアレルギーも見えない */
function hiddenFields(permissions: Permissions): Guest {
  return Object.fromEntries(
    hiddenFieldsOf(RESERVATION_GUEST_FIELDS, permissions).map((field) => [
      field,
      EMPTY[field] ?? null,
    ]),
  );
}

function hide<T extends object>(row: T, hidden: Guest): T {
  const next = { ...row } as Record<string, unknown>;
  for (const [field, value] of Object.entries(hidden)) {
    if (field in next) next[field] = value;
  }
  if ('ticketNo' in next) {
    // 待ちの名前は «必ずある» 型なので、伏せるときも空にする
    if (next.guestName === null) next.guestName = '';
    // 呼び出したお客様へメールが届くかは、連絡先を見られない担当者にも要る。アドレスは返さない
    if ('guestEmail' in hidden) {
      next.hasEmail = (row as Partial<WaitlistEntry>).guestEmail !== null;
    }
  }
  return next as T;
}

/** 履歴の前後の値。見せない項目は «変わったこと» だけを残す */
export function hideFromChanges(
  changes: LedgerEvent['changes'],
  permissions: Permissions,
): LedgerEvent['changes'] {
  const hidden = hiddenFields(permissions);
  if (Object.keys(hidden).length === 0) return changes;
  return Object.fromEntries(
    Object.entries(changes).map(([field, change]) => [
      field,
      field in hidden || field === LOST_FIELD
        ? { from: null, to: null }
        : change,
    ]),
  );
}

function hideFromState(
  state: LedgerState,
  permissions: Permissions,
): LedgerState {
  const hidden = hiddenFields(permissions);
  if (Object.keys(hidden).length === 0) return state;
  const each = <T extends object>(rows: Readonly<Record<string, T>>) =>
    Object.fromEntries(
      Object.entries(rows).map(([id, row]) => [id, hide(row, hidden)]),
    );
  return {
    ...state,
    reservations: each(state.reservations),
    waitlist: each(state.waitlist),
  };
}

function hideFromPatch(op: PatchOp, permissions: Permissions): PatchOp {
  if (op.op !== 'insert') return op;
  if (op.table !== 'reservations' && op.table !== 'waitlist') return op;
  return { ...op, row: hide(op.row, hiddenFields(permissions)) } as PatchOp;
}
