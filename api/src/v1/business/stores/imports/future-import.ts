import { Injectable } from '@nestjs/common';
import {
  type CurrentTarget,
  type ImportedReservation,
  type RevertPlan,
  withoutEditedReservation,
} from '@shared/domain/import';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import type { LedgerContext } from '@shared/domain/ledger/decide';
import {
  type Reconciled,
  reconcile,
  reconcileAll,
} from '@shared/domain/ledger/merge';
import type { LedgerState } from '@shared/domain/ledger/types';
import type { Prisma } from '../../../../../../shared/prisma/client';
import {
  type ActorContext,
  BusinessTransaction,
  type Tx,
} from '../../../../core/business';
import { uuidFrom } from '../../../../core/business/content-hash';
import { humanCodeFrom } from '../../../../core/business/secrets';
import { LedgerRepository, LedgerWriter } from '../../../../core/ledger';
import {
  type Applied,
  createdIdOf,
  guestIdOf,
  type ImportStore,
  type RunningJob,
  toFailedRow,
  toRowData,
  uuids,
  type WriteAction,
} from './import-rows';
import type { ImportWriter, RevertingJob } from './import-target';
import {
  readReservations,
  type ReservationUpdate,
  toStaffNote,
  withoutStoreEdits,
} from './reservation-records';

export const IMPORT_ACTOR: ActorContext = { kind: 'system', job: 'import' };
type Action = WriteAction<ImportedReservation>;
type ResultRow = Prisma.import_rowsCreateManyInput;
const saveRow = async (db: Tx, row: ResultRow): Promise<void> => {
  await db.import_rows.createMany({ data: [row], skipDuplicates: true });
};
type Changes = Extract<
  LedgerCommand,
  { type: 'reservation.update' }
>['changes'];

/**
 * #2194 これから来店する予約の取り込み。
 *
 * 【設計】台帳の書き込み口（LedgerWriter）を 1 件ずつ通す。まとめて直接書くと、卓の重なり・
 * 在庫・端末への反映・自動配席を別に作ることになる。客とはもう約束しているため `isReplay` で渡し、
 * 満席でも断らずに «席が未定» で登録する（受信箱に新着を 1 件ずつ出すことも無い）。
 */
@Injectable()
export class FutureImport implements ImportWriter {
  readonly chunkSize = 1;

  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly writer: LedgerWriter,
    private readonly ledger: LedgerRepository,
  ) {}

  async apply(job: RunningJob, actions: readonly WriteAction[]): Promise<void> {
    for (const action of actions as readonly Action[])
      await this.applyOne(job, action);
  }

  private async applyOne(job: RunningJob, action: Action): Promise<void> {
    const row =
      action.type === 'create'
        ? await this.create(job, action)
        : action.type === 'update'
          ? await this.update(job, action)
          : toRowData(job.id, action);
    // 台帳への登録は同じ番号で 2 回呼んでも 1 回しか効かないので、結果を後から残してよい。
    // 更新した行の結果は、更新と一緒に残してある
    await saveRow(this.transaction.db, row);
  }

  /** 行の結果を返す */
  private async create(job: RunningJob, action: Action): Promise<ResultRow> {
    const result = await this.writer.write({
      storeId: job.store.storeId,
      mutationId: uuidFrom('import', job.id, action.rowNo, 0),
      serviceDate: action.record.serviceDate,
      command: this.toCreate(job, action),
      channel: 'staff',
      actor: IMPORT_ACTOR,
      isReplay: true,
    });
    return result.outcome === 'rejected'
      ? toFailedRow(job.id, action, result.reason?.code ?? 'rejected')
      : toRowData(job.id, action);
  }

  /**
   * 登録済みの予約の更新。確認の画面を開いた後に店舗が変更した項目は、上書きしない（#2393）。
   * 何を更新したかは書き込みの中で決まるため、行の結果も同じトランザクションで残す。断られた行も同じで、
   * 更新しなかった項目を、断られた理由と一緒に残す
   */
  private async update(
    job: RunningJob,
    action: ReservationUpdate,
  ): Promise<ResultRow> {
    const { targetId: id } = action;
    const [command] = toCommands(
      id,
      action.patch,
      guestIdOf(job, action.rowNo),
    );
    let row = toRowData(job.id, action);
    if (!command) return row;
    const read = async (db: Tx) =>
      (await readReservations(db, job.store, { ids: [id] }))[0];
    const seen = await read(this.transaction.db);
    let kept: readonly string[] = [];
    const result = await this.writer.write({
      storeId: job.store.storeId,
      mutationId: uuidFrom('import', job.id, action.rowNo, 0),
      // 日付を店舗が変更した予約は、変更した後の日の台帳で判定する
      serviceDate: seen
        ? (withoutEditedReservation(action, seen).patch.serviceDate ??
          seen.serviceDate)
        : action.record.serviceDate,
      command,
      channel: 'staff',
      actor: IMPORT_ACTOR,
      judge: async (tx, state, ctx) => {
        const now = await read(tx);
        // 店舗が削除した予約は、台帳が断る
        const left =
          now && (await withoutStoreEdits(tx, this.ledger, job, action, now));
        // 取り消す行では、取り消しだけを行う。取り消せないときに、ほかの項目だけを変えない
        const isCancelKept =
          left && action.patch.status === 'cancelled' && !left.patch.status;
        const commands = !left
          ? [command]
          : isCancelKept
            ? []
            : toCommands(id, left.patch, left.guestId);
        const applied: Applied =
          left && !isCancelKept
            ? left.applied
            : {
                patch: {},
                before: {},
                kept: isCancelKept ? ['status'] : Object.keys(action.patch),
              };
        kept = applied.kept ?? [];
        const { reconciled, failure } = reconcileBoth(state, commands, ctx);
        const refused = reconciled.decision.ok ? failure : reconciled.code;
        row = refused
          ? toFailedRow(job.id, action, refused, kept)
          : toRowData(job.id, action, applied);
        // 断られたときは alongside が呼ばれない
        if (!reconciled.decision.ok) await saveRow(tx, row);
        return reconciled;
      },
      alongside: (tx) => saveRow(tx, row),
    });
    return result.outcome === 'rejected'
      ? toFailedRow(job.id, action, result.reason?.code ?? 'rejected', kept)
      : row;
  }

  private toCreate(job: RunningJob, action: Action): LedgerCommand {
    const { record } = action;
    const id = createdIdOf(job.id, action.rowNo);
    return {
      type: 'reservation.create',
      id,
      code: humanCodeFrom(id, 8),
      source: 'import',
      sourceMedia: record.sourceMedia,
      externalId: record.externalId,
      startMs: record.startMs,
      partySize: record.partySize,
      childCount: record.childCount,
      durationMinutes: record.durationMinutes,
      details: {
        ...toDetails(record),
        guestId: guestIdOf(job, action.rowNo),
      },
      courses: ordersOf(record.courses),
      ...(record.tableIds.length > 0
        ? { tableIds: record.tableIds, onConflict: 'reject' as const }
        : {}),
    };
  }

  /** 登録した予約は、値を比べずに «だれかが操作したか» で見る。配席や顧客との結び付けは自動でも変わるため */
  async readCurrent(
    db: Tx,
    store: ImportStore,
    created: readonly string[],
    updated: readonly string[],
  ): Promise<CurrentTarget<object>[]> {
    return readCurrentReservations(db, store, created, updated);
  }

  async remove(job: RevertingJob, ids: readonly string[]): Promise<void> {
    const rows = await this.transaction.db.reservations.findMany({
      where: { id: { in: [...ids] }, status: { not: 'deleted' } },
      select: { id: true, service_date: true },
    });
    for (const row of rows)
      await this.writer.write({
        storeId: job.store.storeId,
        mutationId: uuidFrom('import_revert', job.id, row.id),
        serviceDate: row.service_date.toISOString().slice(0, 10),
        command: { type: 'reservation.action', id: row.id, action: 'delete' },
        channel: 'staff',
        actor: IMPORT_ACTOR,
      });
    // 削除した予約に連絡先が残っていると、顧客との結び付けが、削除した顧客をもう一度登録する
    await this.transaction.db.$executeRaw`
      UPDATE booking.reservations SET guest_id = NULL, guest_name = NULL, guest_phone_e164 = NULL, guest_email = NULL,
        guest_request = NULL, allergies = '{}', occasion = NULL, staff_note = NULL
      WHERE id = ANY(${uuids(ids)}) AND store_id = ${job.store.storeId}::uuid AND status = 'deleted'`;
  }

  async restore(
    job: RevertingJob,
    items: RevertPlan<object>['restore'],
  ): Promise<void> {
    for (const { id, patch } of items) {
      const row = await this.transaction.db.reservations.findUnique({
        where: { id },
        select: { service_date: true, status: true },
      });
      if (!row) continue;
      const before = patch as Partial<ImportedReservation>;
      const isReopened =
        before.status === 'confirmed' && row.status === 'cancelled';
      const commands: LedgerCommand[] = [
        ...(isReopened
          ? [{ type: 'reservation.action', id, action: 'restore' } as const]
          : []),
        ...toCommands(id, before, null),
      ];
      for (const [index, command] of commands.entries())
        await this.writer.write({
          storeId: job.store.storeId,
          mutationId: uuidFrom('import_revert', job.id, id, index),
          serviceDate:
            before.serviceDate ?? row.service_date.toISOString().slice(0, 10),
          command,
          channel: 'staff',
          actor: IMPORT_ACTOR,
        });
    }
  }
}

/** 項目の変更と卓の変更を、続けて当てる。卓だけが断られたときは、項目の変更を残して、断られた理由を返す */
function reconcileBoth(
  state: LedgerState,
  [first, second]: readonly LedgerCommand[],
  ctx: LedgerContext,
): { reconciled: Reconciled; failure: string | null } {
  const done = first
    ? reconcile(state, first, ctx)
    : reconcileAll(state, [], ctx);
  if (!done.decision.ok || !second) return { reconciled: done, failure: null };
  const next = reconcile(done.decision.state, second, ctx);
  if (!next.decision.ok) return { reconciled: done, failure: next.code };
  return {
    reconciled: {
      ...done,
      decision: {
        ...next.decision,
        patch: [...done.decision.patch, ...next.decision.patch],
        events: [...done.decision.events, ...next.decision.events],
        warnings: [...done.decision.warnings, ...next.decision.warnings],
      },
    },
    failure: null,
  };
}

const ordersOf = (courses: ImportedReservation['courses']) =>
  courses.flatMap((course) =>
    course.courseId
      ? [{ courseId: course.courseId, quantity: course.quantity }]
      : [],
  );

const toDetails = (record: ImportedReservation) => ({
  guestName: record.guestName,
  guestPhoneE164: record.guestPhoneE164,
  guestEmail: record.guestEmail,
  guestRequest: record.guestRequest,
  allergies: record.allergies,
  occasion: record.occasion,
  staffNote: toStaffNote(record),
  tags: record.tags,
  billAmount: record.billAmount,
});

/** 変わった項目 → 台帳の操作 */
function toCommands(
  id: string,
  patch: Partial<ImportedReservation>,
  guestId: string | null,
): LedgerCommand[] {
  if (patch.status === 'cancelled')
    return [
      {
        type: 'reservation.action',
        id,
        action: 'cancel',
        cancelledBy: 'store',
      },
    ];
  const changes: Changes = {
    ...pick(patch, [
      'startMs',
      'partySize',
      'childCount',
      'guestName',
      'guestPhoneE164',
      'guestEmail',
      'guestRequest',
      'allergies',
      'occasion',
      'staffNote',
      'tags',
      'billAmount',
    ]),
    ...(patch.durationMinutes
      ? { durationMinutes: patch.durationMinutes }
      : {}),
    ...(patch.courses ? { courses: ordersOf(patch.courses) } : {}),
    ...(guestId && patch.guestName !== undefined ? { guestId } : {}),
  };
  return [
    ...(Object.keys(changes).length > 0
      ? [{ type: 'reservation.update', id, changes } as const]
      : []),
    ...(patch.tableIds && patch.tableIds.length > 0
      ? [
          {
            type: 'seating.assign',
            reservationId: id,
            tableIds: patch.tableIds,
            onConflict: 'reject',
          } as const,
        ]
      : []),
  ];
}

function pick<R extends object, K extends keyof R>(
  record: R,
  keys: readonly K[],
): Partial<Pick<R, K>> {
  const picked: Partial<Pick<R, K>> = {};
  for (const key of keys)
    if (record[key] !== undefined) picked[key] = record[key];
  return picked;
}

export async function readCurrentReservations(
  db: Tx,
  store: ImportStore,
  created: readonly string[],
  updated: readonly string[],
): Promise<CurrentTarget<object>[]> {
  const ids = [...new Set([...created, ...updated])];
  const [rows, used] = await Promise.all([
    readReservations(db, store, { ids }),
    db.$queryRaw<{ id: string }[]>`
      SELECT r.id FROM unnest(${uuids(created)}) AS r(id)
      WHERE EXISTS (SELECT 1 FROM booking.reservation_events e WHERE e.reservation_id = r.id
          AND e.actor_kind NOT IN ('system', 'auto_assign'))
        OR EXISTS (SELECT 1 FROM booking.pos_tickets p WHERE p.reservation_id = r.id)
        OR EXISTS (SELECT 1 FROM booking.messages m WHERE m.reservation_id = r.id)`,
  ]);
  const inUse = new Set(used.map((row) => row.id));
  const isCreated = new Set(created);
  return rows.map(
    ({ id, tableIds: _tables, courses: _courses, ...record }) => ({
      id,
      record: isCreated.has(id) ? {} : record,
      isInUse: inUse.has(id),
    }),
  );
}
