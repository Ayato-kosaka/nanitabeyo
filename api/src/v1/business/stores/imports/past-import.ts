import { Injectable } from '@nestjs/common';
import type {
  AppliedRow,
  CurrentTarget,
  ImportedReservation,
} from '@shared/domain/import';
import type { Prisma } from '../../../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../../../core/business';
import { humanCodeFrom } from '../../../../core/business/secrets';
import {
  enqueueOutbox,
  LedgerRepository,
  LedgerWriter,
} from '../../../../core/ledger';
import { readCurrentReservations } from './future-import';
import {
  type Applied,
  createdIdOf,
  guestIdOf,
  type ImportStore,
  type RunningJob,
  toRowData,
  uuids,
  type WriteAction,
} from './import-rows';
import {
  type ImportWriter,
  planRevertOf,
  type RevertingJob,
  type SettleReverted,
} from './import-target';
import {
  readReservations,
  type ReservationUpdate,
  toStaffNote,
  withoutStoreEdits,
} from './reservation-records';

type Action = WriteAction<ImportedReservation>;
const MINUTE = 60_000;
/** 来店回数の数え直しを、この数ずつ 10 秒おきに送る。予約の連絡など、ほかの送信を待たせない */
const RECOUNT_BATCH = 100;

/**
 * #2194 過去の予約の取り込み。顧客の来店履歴と分析のために残す。
 *
 * 【設計】卓の在庫・配席・客への連絡のどれにも関係しないため、台帳の操作としては書かず、
 * まとめて登録する。数万件を 1 件ずつ台帳へ通すと数時間かかる。
 */
@Injectable()
export class PastImport implements ImportWriter {
  readonly chunkSize = 200;

  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly writer: LedgerWriter,
    private readonly ledger: LedgerRepository,
  ) {}

  async apply(job: RunningJob, actions: readonly WriteAction[]): Promise<void> {
    const rows = actions as readonly Action[];
    const { storeId } = job.store;
    const { default_duration_minutes: usual } =
      await this.transaction.db.store_settings.findUniqueOrThrow({
        where: { store_id: storeId },
        select: { default_duration_minutes: true },
      });
    const created = rows
      .filter((action) => action.type === 'create')
      .map((action) => toRow(job, action, usual));
    await this.transaction.run(
      async (tx) => {
        await tx.reservations.createMany({
          data: created.map((row) => row.reservation),
        });
        await tx.reservation_tables.createMany({
          data: created.flatMap((row) => row.tables),
        });
        await tx.reservation_courses.createMany({
          data: created.flatMap((row) => row.courses),
        });
        await tx.reservation_events.createMany({
          data: created.map((row) => row.event),
        });
        const applied = await this.updateAll(
          tx,
          job,
          rows.filter((action) => action.type === 'update'),
        );
        await tx.import_rows.createMany({
          data: rows.map((action) =>
            toRowData(job.id, action, applied.get(action.rowNo)),
          ),
        });
      },
      { timeoutMs: 30_000 },
    );
  }

  /** #2393 確認の画面を開いた後に店舗が変更した項目は、上書きしない。行番号 → 実際に書いた内容を返す */
  private async updateAll(
    tx: Tx,
    job: RunningJob,
    actions: readonly ReservationUpdate[],
  ): Promise<Map<number, Applied>> {
    const applied = new Map<number, Applied>();
    if (actions.length === 0) return applied;
    await this.ledger.lockStore(tx, job.store.storeId);
    const rows = await readReservations(tx, job.store, {
      ids: actions.map((action) => action.targetId),
    });
    const current = new Map(rows.map((row) => [row.id, row]));
    for (const action of actions) {
      const now = current.get(action.targetId);
      if (!now) {
        // 店舗が削除した予約
        const kept = Object.keys(action.patch);
        applied.set(action.rowNo, { patch: {}, before: {}, kept });
        continue;
      }
      const left = await withoutStoreEdits(tx, this.ledger, job, action, now);
      applied.set(action.rowNo, left.applied);
      if (Object.keys(left.patch).length > 0 || left.guestId)
        await this.update(tx, now.id, left.patch, left.guestId);
    }
    return applied;
  }

  /** 過ぎた予約の訂正。終わりの時刻は、始まりを動かした分だけ動かす */
  private async update(
    tx: Tx,
    id: string,
    patch: Partial<ImportedReservation>,
    guestId: string | null,
  ): Promise<void> {
    const row = await tx.reservations.findUnique({
      where: { id },
      select: { start_at: true, end_at: true },
    });
    if (!row) return;
    const startMs = patch.startMs ?? row.start_at.getTime();
    const length = patch.durationMinutes
      ? patch.durationMinutes * MINUTE
      : row.end_at.getTime() - row.start_at.getTime();
    await tx.reservations.update({
      where: { id },
      data: {
        start_at: new Date(startMs),
        end_at: new Date(startMs + length),
        service_date: patch.serviceDate && new Date(patch.serviceDate),
        party_size: patch.partySize,
        child_count: patch.childCount,
        status: patch.status,
        guest_name: patch.guestName,
        guest_phone_e164: patch.guestPhoneE164,
        guest_email: patch.guestEmail,
        guest_request: patch.guestRequest,
        allergies: patch.allergies && [...patch.allergies],
        occasion: patch.occasion,
        staff_note: patch.staffNote,
        tags: patch.tags && [...patch.tags],
        source_media: patch.sourceMedia,
        bill_amount: patch.billAmount,
        ...(guestId ? { guest_id: guestId } : {}),
        updated_at: new Date(),
        lock_no: { increment: 1 },
      },
      select: { id: true },
    });
  }

  async finish(job: RunningJob): Promise<void> {
    await this.recount(job, {
      job_id: job.id,
      outcome: { in: ['created', 'updated'] },
    });
    await this.announce(job.store, job.id);
  }

  /** 関係する顧客の来店回数を数え直す */
  private async recount(
    job: RevertingJob,
    where: Prisma.import_rowsWhereInput,
    also: readonly string[] = [],
  ): Promise<void> {
    const { db } = this.transaction;
    const rows = await db.import_rows.findMany({
      where,
      select: { target_id: true },
    });
    const guests = await db.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT guest_id AS id FROM booking.reservations
      WHERE id = ANY(${uuids(rows.flatMap((row) => row.target_id ?? []))}) AND guest_id IS NOT NULL`;
    const ids = [...new Set([...guests.map((row) => row.id), ...also])];
    const now = Date.now();
    await this.transaction.run(
      (tx) =>
        enqueueOutbox(
          tx,
          job.store.storeId,
          ids.map((guestId, index) => ({
            topic: 'guest.recount',
            payload: { guestId },
            coalesceKey: guestId,
            notBefore: new Date(
              now + Math.floor(index / RECOUNT_BATCH) * 10_000,
            ),
          })),
        ),
      { timeoutMs: 60_000 },
    );
  }

  /** 開いている端末に、予約の一覧を読み直させる */
  private async announce(store: ImportStore, jobId: string): Promise<void> {
    const seq = await this.transaction.run((tx) =>
      this.writer.noteStructureChange(tx, store.storeId, 'table', jobId),
    );
    this.writer.announce(store.storeId, seq);
  }

  async readCurrent(
    db: Tx,
    store: ImportStore,
    created: readonly string[],
    updated: readonly string[],
  ): Promise<CurrentTarget<object>[]> {
    const rows = await readCurrentReservations(db, store, created, updated);
    // 過去の予約の更新では、卓とコースを書かない
    return rows.map(({ record, ...row }) => {
      const { tableIds: _tables, courses: _courses, ...written } = record;
      return { ...row, record: written };
    });
  }

  async revert(
    job: RevertingJob,
    rows: readonly AppliedRow<object>[],
    settle: SettleReverted,
  ): Promise<void> {
    const { storeId } = job.store;
    const ids = [...new Set(rows.map((row) => row.targetId))];
    const guests = await this.transaction.run(
      async (tx) => {
        await this.ledger.lockStore(tx, storeId);
        const plan = await planRevertOf(tx, this, job, rows);
        const linked = await tx.reservations.findMany({
          where: { id: { in: [...plan.removeIds] }, guest_id: { not: null } },
          select: { guest_id: true },
        });
        await tx.reservations.deleteMany({
          where: { id: { in: [...plan.removeIds] }, store_id: storeId },
        });
        for (const { id, patch } of plan.restore)
          await this.update(tx, id, patch, null);
        await settle(tx, ids, plan.keep);
        return linked.map((row) => row.guest_id!);
      },
      { timeoutMs: 30_000 },
    );
    if (guests.length > 0)
      await this.recount(job, { job_id: job.id, row_no: -1 }, guests);
  }

  async finishRevert(job: RevertingJob): Promise<void> {
    await this.recount(job, { job_id: job.id, outcome: 'updated' });
    await this.announce(job.store, job.id);
  }
}

function toRow(job: RunningJob, action: Action, usualMinutes: number) {
  const { record } = action;
  const { storeId } = job.store;
  const id = createdIdOf(job.id, action.rowNo);
  const start = new Date(record.startMs);
  const end = new Date(
    record.startMs + (record.durationMinutes ?? usualMinutes) * MINUTE,
  );
  const received = new Date(record.receivedAtMs ?? record.startMs);
  const isVisited = record.status === 'left';
  return {
    reservation: {
      id,
      store_id: storeId,
      code: humanCodeFrom(id, 8),
      // 結果が書かれていない過去の予約（confirmed）は、来店したものとして数えない
      status: record.status,
      party_size: record.partySize,
      child_count: record.childCount,
      start_at: start,
      end_at: end,
      service_date: new Date(record.serviceDate),
      source: 'import',
      source_media: record.sourceMedia,
      external_id: record.externalId,
      guest_id: guestIdOf(job, action.rowNo),
      guest_name: record.guestName,
      guest_phone_e164: record.guestPhoneE164,
      guest_email: record.guestEmail,
      guest_request: record.guestRequest,
      allergies: [...record.allergies],
      occasion: record.occasion,
      staff_note: toStaffNote(record),
      tags: [...record.tags],
      is_unassigned: false,
      confirmed_at: received,
      ...(isVisited ? { seated_at: start, left_at: end } : {}),
      ...(record.status === 'cancelled' ? { cancelled_at: received } : {}),
      bill_amount: record.billAmount,
      created_by_kind: 'system',
      created_at: received,
    } satisfies Prisma.reservationsCreateManyInput,
    tables: record.tableIds.map((tableId) => ({
      reservation_id: id,
      store_id: storeId,
      table_id: tableId,
      start_at: start,
      end_at: end,
      is_blocking: false,
    })),
    courses: record.courses.map((course) => ({
      reservation_id: id,
      course_id: course.courseId,
      name: course.name,
      quantity: course.quantity,
      unit_amount: course.unitAmount,
    })),
    event: {
      store_id: storeId,
      reservation_id: id,
      kind: 'created',
      actor_kind: 'system',
      actor_name: 'import',
      batch_id: job.id,
      occurred_at: received,
    },
  };
}
