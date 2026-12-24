import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ledgerError } from '@shared/contracts/errors';
import type {
  SeatingDay,
  SeatingRun,
  SeatingTrigger,
} from '@shared/contracts/seating';
import { openingMs } from '@shared/domain/ledger/clock';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import { proposeSeating } from '@shared/domain/ledger/propose';
import {
  diffSinceReview,
  reservationsOfDay,
} from '@shared/domain/ledger/select';
import type { LedgerState } from '@shared/domain/ledger/types';
import { isOccupying } from '@shared/domain/reservationStatus';
import { toServiceTime } from '@shared/domain/serviceDate';
import type {
  assignment_runs,
  Prisma,
} from '../../../../../shared/prisma/client';
import {
  type ActorContext,
  BusinessException,
  BusinessTransaction,
  type Tx,
} from '../../../core/business';
import {
  LedgerRepository,
  LedgerWriter,
  type LedgerWritten,
  type OutboxEntry,
} from '../../../core/ledger';

export const SEATING_TOPIC = 'seating.propose';
const MINUTE = 60_000;
/** 案を作ってから当てるまでに人が触った、を何回までやり直すか */
const MAX_TRIES = 3;
const ENGINE = 'augment';
const AUTO_ACTOR: ActorContext = { kind: 'system', job: 'auto_assign' };

/** 店の人が卓を外した・戻した直後に自動で置き直すと、手の下で札が動く。次の予約の変化を待つ */
const LEFT_TO_STAFF: ReadonlySet<LedgerCommand['type']> = new Set([
  'seating.apply_plan',
  'seating.unassign',
  'batch.undo',
]);

const waitingCount = (state: LedgerState) =>
  reservationsOfDay(state).filter(
    (r) => r.isUnassigned && !r.isPrivateHire && isOccupying(r.status),
  ).length;

/**
 * 予約が入った・変わった・消えたあと、卓の決まっていない組が残っていれば組み直しを積む。
 *
 * 【設計】予約 1 件の卓は、受けたときに台帳が決めている。ここで要るのは、そのとき決まらなかった組
 * （提携サイトの重複・切れている間の予約・使えなくなった卓）を、空きができたら入れ直すこと。
 */
export function planSeating({
  after,
  before,
  command,
}: LedgerWritten): OutboxEntry[] {
  if (LEFT_TO_STAFF.has(command.type) || !after.settings.autoAssignEnabled) {
    return [];
  }
  const entry = (serviceDate: string, trigger: SeatingTrigger) => ({
    topic: SEATING_TOPIC,
    payload: { serviceDate, trigger },
    coalesceKey: `${SEATING_TOPIC}:${serviceDate}`,
  });
  const entries =
    waitingCount(after) > 0
      ? [entry(after.serviceDate, triggerOf(before, after))]
      : [];
  // 別の日から移ってきた。元の日の席が空いたので、そちらも見る
  for (const [id, now] of Object.entries(after.reservations)) {
    const was = before.reservations[id];
    if (was && now !== was && was.serviceDate !== now.serviceDate) {
      entries.push(entry(was.serviceDate, 'removed'));
    }
  }
  return entries;
}

function triggerOf(before: LedgerState, after: LedgerState): SeatingTrigger {
  const count = ({ reservations }: LedgerState) =>
    Object.values(reservations).filter((r) => isOccupying(r.status)).length;
  const difference = count(after) - count(before);
  if (difference === 0) return 'changed';
  return difference > 0 ? 'booked' : 'removed';
}

/** #2194 自動配席。案は shared/domain/ledger/propose が作り、当てるのは台帳の操作（固定・来店中は台帳が守る） */
@Injectable()
export class AutoSeating {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
    private readonly writer: LedgerWriter,
  ) {}

  /** 積まれた組み直し。同じ日の分が 2 度届いても、2 度目は置くものが無い */
  async runAuto(
    storeId: string,
    serviceDate: string,
    trigger: SeatingTrigger,
  ): Promise<void> {
    const { state } = await this.load(storeId, serviceDate);
    const isPast = serviceDate < todayOf(state);
    const isClosed = state.day?.state === 'closed';
    if (!state.settings.autoAssignEnabled || isPast || isClosed) return;
    if (waitingCount(state) === 0) return;
    await this.run(storeId, serviceDate, trigger, AUTO_ACTOR);
  }

  /** @param actor 省くと、いまの操作の人 */
  async run(
    storeId: string,
    serviceDate: string,
    trigger: SeatingTrigger,
    actor?: ActorContext,
  ): Promise<SeatingRun> {
    const startedMs = Date.now();
    const seen = { seq: 0, unassignedCount: 0 };
    for (let tries = 1; tries <= MAX_TRIES; tries += 1) {
      const { state, seq } = await this.load(storeId, serviceDate);
      const { command, unplaced } = proposeSeating(state, Date.now());
      Object.assign(seen, { seq, unassignedCount: unplaced.length });
      const row = (
        id: string,
        status: SeatingRun['status'],
        moves: SeatingRun['moves'],
      ) => ({
        id,
        store_id: storeId,
        service_date: new Date(serviceDate),
        trigger,
        engine: ENGINE,
        status,
        based_on_seq: seq,
        moved_count: moves.length,
        unassigned_count: unplaced.length,
        duration_ms: Date.now() - startedMs,
        diff: moves as unknown as Prisma.InputJsonArray,
      });
      if (!command) {
        return this.save(
          this.transaction.db,
          row(randomUUID(), 'no_change', []),
        );
      }
      // 記録の ID を操作の鍵と同じにする。«この組み直しを戻す» が、記録だけから 1 回でできる
      const mutationId = randomUUID();
      const saved: SeatingRun[] = [];
      const result = await this.writer.write({
        storeId,
        serviceDate,
        mutationId,
        command,
        channel: 'staff',
        actor,
        alongside: async (tx) => {
          saved.push(
            await this.save(tx, row(mutationId, 'applied', command.moves)),
          );
        },
      });
      if (result.outcome !== 'rejected') return saved[saved.length - 1];
      if (result.reason?.code !== 'plan_stale') {
        const { status, body } = ledgerError(result.reason!);
        throw new BusinessException(
          status,
          body.code,
          body.message,
          body.details,
        );
      }
    }
    return this.save(this.transaction.db, {
      store_id: storeId,
      service_date: new Date(serviceDate),
      trigger,
      engine: ENGINE,
      status: 'stale',
      based_on_seq: seen.seq,
      unassigned_count: seen.unassignedCount,
      duration_ms: Date.now() - startedMs,
    });
  }

  async readDay(storeId: string, serviceDate: string): Promise<SeatingDay> {
    const { state, seq } = await this.load(storeId, serviceDate);
    const { settings, day } = state;
    const opening = openingMs(state);
    const { command, unplaced } = proposeSeating(state, Date.now());
    const [lastRun] = await this.readRuns(storeId, serviceDate, 1);
    return {
      date: serviceDate,
      state: day?.state ?? 'open',
      freezeMode: settings.freezeMode,
      freezeMs: opening && opening - settings.freezeMinutesBeforeOpen * MINUTE,
      frozenMs: day?.frozenMs ?? null,
      reviewedMs: day?.reviewedMs ?? null,
      changes: diffSinceReview(state),
      proposal: command,
      unplaced,
      lastRun: lastRun ?? null,
      seq,
    };
  }

  async readRuns(
    storeId: string,
    serviceDate: string,
    limit: number,
  ): Promise<SeatingRun[]> {
    const rows = await this.transaction.db.assignment_runs.findMany({
      where: { store_id: storeId, service_date: new Date(serviceDate) },
      orderBy: { created_at: 'desc' },
      take: limit,
    });
    return rows.map(toRun);
  }

  private async save(
    tx: Tx,
    data: Prisma.assignment_runsUncheckedCreateInput,
  ): Promise<SeatingRun> {
    return toRun(await tx.assignment_runs.create({ data }));
  }

  /** 番号と台帳を «同じ瞬間の姿» で読む */
  private load(storeId: string, serviceDate: string) {
    return this.transaction.run(
      async (tx) => {
        const seq = await this.ledger.readSeq(tx, storeId);
        return {
          seq,
          state: await this.ledger.loadState(tx, storeId, serviceDate, seq),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }
}

const todayOf = ({ timeZone, settings }: LedgerState) =>
  toServiceTime(new Date(), timeZone, settings.dayEndHour).serviceDate;

const toRun = (row: assignment_runs): SeatingRun => ({
  id: row.id,
  trigger: row.trigger as SeatingTrigger,
  status: row.status as SeatingRun['status'],
  moves: row.diff as unknown as SeatingRun['moves'],
  unassignedCount: row.unassigned_count,
  durationMs: row.duration_ms,
  createdMs: row.created_at.getTime(),
});
