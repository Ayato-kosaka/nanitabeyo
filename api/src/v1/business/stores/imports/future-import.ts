import { Injectable } from '@nestjs/common';
import {
  type AppliedRow,
  type CurrentTarget,
  type ImportedReservation,
  withoutEditedReservation,
} from '@shared/domain/import';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import type { Accepted, LedgerContext } from '@shared/domain/ledger/decide';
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
  isoDate,
  type RunningJob,
  toFailedRow,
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
    let refusedRow = (code: string) => toFailedRow(job.id, action, code);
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
        const nothing = { patch: {}, before: {}, kept: applied.kept };
        refusedRow = (code) => toFailedRow(job.id, action, code, nothing);
        const { reconciled, failure } = reconcileBoth(state, commands, ctx);
        if (!reconciled.decision.ok) row = refusedRow(reconciled.code);
        else if (failure)
          row = toFailedRow(job.id, action, failure, withoutSeats(applied));
        else row = toRowData(job.id, action, applied);
        // 断られたときは alongside が呼ばれない
        if (!reconciled.decision.ok) await saveRow(tx, row);
        return reconciled;
      },
      alongside: (tx) => saveRow(tx, row),
    });
    return result.outcome === 'rejected'
      ? refusedRow(result.reason?.code ?? 'rejected')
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
    const rows = await readCurrentReservations(db, store, created, updated);
    const seats = await readManualSeats(db, updated);
    return rows.map(({ record, ...row }) => ({
      ...row,
      // #2405 自動配席が動かした卓は、店舗の変更とみなさない
      record: this.comparable(
        seats.has(row.id) ? record : { ...record, tableIds: undefined },
      ),
    }));
  }

  /** コースは台帳に書いた項目だけを、卓は並びの違いを除いて比べる */
  comparable({
    courses,
    tableIds,
    ...record
  }: Partial<ImportedReservation>): object {
    return {
      ...record,
      ...(courses ? { courses: ordersOf(courses) } : {}),
      ...(tableIds ? { tableIds: [...tableIds].sort() } : {}),
    };
  }

  /** 予約 1 件ずつ、台帳の書き込みの中で計画し直す。台帳が断った操作の項目は、残したものとして記録する */
  async revert(
    job: RevertingJob,
    rows: readonly AppliedRow<object>[],
    settle: SettleReverted,
  ): Promise<void> {
    for (const id of new Set(rows.map((row) => row.targetId))) {
      const own = rows.filter((row) => row.targetId === id);
      await this.revertOne(job, id, own, settle);
    }
  }

  private async revertOne(
    job: RevertingJob,
    id: string,
    rows: readonly AppliedRow<object>[],
    settle: SettleReverted,
  ): Promise<void> {
    const { db } = this.transaction;
    const planOf = async (tx: Tx) => {
      const plan = await planRevertOf(tx, this, job, rows);
      const before: Partial<ImportedReservation> = Object.assign(
        {},
        ...plan.restore.map(({ patch }) => patch),
      );
      const isRemoved = plan.removeIds.length > 0;
      return { before, isRemoved, keep: plan.keep };
    };
    const [row, { before: seen }] = await Promise.all([
      db.reservations.findUnique({
        where: { id },
        select: { service_date: true },
      }),
      planOf(db),
    ]);
    if (!row) return settle(db, [id], []);
    const remove: LedgerCommand = {
      type: 'reservation.action',
      id,
      action: 'delete',
    };
    const result = await this.writer.write({
      storeId: job.store.storeId,
      mutationId: uuidFrom('import_revert', job.id, id),
      serviceDate: seen.serviceDate ?? isoDate(row.service_date)!,
      reservationIds: [id],
      command: remove,
      channel: 'staff',
      actor: IMPORT_ACTOR,
      judge: async (tx, state, ctx) => {
        const { before, isRemoved, keep } = await planOf(tx);
        const isReopened =
          before.status === 'confirmed' &&
          state.reservations[id]?.status === 'cancelled';
        const { reconciled, refused } = reconcileEach(
          state,
          isRemoved
            ? [remove]
            : [
                ...(isReopened
                  ? [
                      {
                        type: 'reservation.action',
                        id,
                        action: 'restore',
                      } as const,
                    ]
                  : []),
                ...toCommands(id, before, null),
              ],
          ctx,
        );
        const fields = [
          ...keep.flatMap((item) => item.fields),
          ...refused.flatMap(fieldsOf),
        ];
        const isKept = keep.length > 0 || refused.length > 0;
        await settle(tx, [id], isKept ? [{ id, fields }] : []);
        return reconciled;
      },
      // 削除した予約に連絡先が残っていると、顧客との結び付けが、削除した顧客をもう一度登録する
      alongside: async (tx, { after }) => {
        if (after.reservations[id]?.status !== 'deleted') return;
        await tx.$executeRaw`
          UPDATE booking.reservations SET guest_id = NULL, guest_name = NULL, guest_phone_e164 = NULL, guest_email = NULL,
            guest_request = NULL, allergies = '{}', occasion = NULL, staff_note = NULL
          WHERE id = ${id}::uuid AND store_id = ${job.store.storeId}::uuid`;
      },
    });
    // 卓の重なりを DB が断った。判定のときの記録に、戻せなかったことを足す
    if (result.outcome === 'rejected' && !result.isRepeat)
      await settle(db, [id], [{ id, fields: Object.keys(seen) }]);
  }
}

/** 1 つずつ当て、台帳が断った操作だけを飛ばす */
function reconcileEach(
  state: LedgerState,
  commands: readonly LedgerCommand[],
  ctx: LedgerContext,
): { reconciled: Reconciled; refused: LedgerCommand[] } {
  let reconciled = reconcileAll(state, [], ctx);
  const refused: LedgerCommand[] = [];
  for (const command of commands) {
    if (!reconciled.decision.ok) break;
    const next = reconcile(reconciled.decision.state, command, ctx);
    if (next.decision.ok)
      reconciled = joined(next, reconciled.decision, next.decision);
    else refused.push(command);
  }
  return { reconciled, refused };
}
const joined = (
  result: Reconciled,
  first: Accepted,
  second: Accepted,
): Reconciled => ({
  ...result,
  decision: {
    ...second,
    patch: [...first.patch, ...second.patch],
    events: [...first.events, ...second.events],
    warnings: [...first.warnings, ...second.warnings],
  },
});
/** 取り消しで台帳が断った操作が、戻すはずだった項目 */
const fieldsOf = (command: LedgerCommand): string[] => {
  if (command.type === 'reservation.update')
    return Object.keys(command.changes);
  if (command.type === 'seating.assign') return ['tableIds'];
  return command.type === 'reservation.action' && command.action === 'restore'
    ? ['status']
    : [];
};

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
    reconciled: joined(done, done.decision, next.decision),
    failure: null,
  };
}
/** 卓だけが断られた行で、実際に更新した内容（#2405） */
const withoutSeats = ({ patch, before, kept }: Applied): Applied => {
  const rest = ({ tableIds: _ids, ...other }: Partial<ImportedReservation>) =>
    other;
  return { patch: rest(patch), before: rest(before), kept };
};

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

/** 最後に卓を決めたのが自動配席ではない予約 */
async function readManualSeats(
  db: Tx,
  ids: readonly string[],
): Promise<Set<string>> {
  const rows = await db.$queryRaw<{ id: string; kind: string }[]>`
    SELECT DISTINCT ON (e.reservation_id) e.reservation_id AS id, e.actor_kind AS kind
    FROM booking.reservation_events e
    WHERE e.reservation_id = ANY(${uuids(ids)}) AND jsonb_exists(e.changes, 'seats')
    ORDER BY e.reservation_id, e.id DESC`;
  return new Set(
    rows.flatMap(({ id, kind }) => (kind === 'auto_assign' ? [] : id)),
  );
}

export async function readCurrentReservations(
  db: Tx,
  store: ImportStore,
  created: readonly string[],
  updated: readonly string[],
): Promise<CurrentTarget<Partial<ImportedReservation>>[]> {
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
  return rows.map(({ id, ...record }) => ({
    id,
    record: isCreated.has(id) ? {} : record,
    isInUse: inUse.has(id),
  }));
}
