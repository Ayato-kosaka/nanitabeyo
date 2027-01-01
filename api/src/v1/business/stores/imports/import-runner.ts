import {
  HttpException,
  Injectable,
  Logger,
  type OnModuleInit,
} from '@nestjs/common';
import { IMPORT_TARGETS, type ImportTarget } from '@shared/contracts/imports';
import { IMPORT_REVERT_DAYS, planRevert } from '@shared/domain/import';
import { Prisma } from '../../../../../../shared/prisma/client';
import {
  AuditService,
  BusinessTransaction,
  readDbError,
  type Tx,
} from '../../../../core/business';
import {
  enqueueOutbox,
  OutboxDispatcher,
  OutboxRegistry,
} from '../../../../core/ledger';
import { FutureImport, IMPORT_ACTOR } from './future-import';
import { GuestImport, toNewGuest } from './guest-import';
import { ImportFiles } from './import-files';
import {
  isWrite,
  type JobSummary,
  KEPT_ROW,
  newGuestIdOf,
  readApplied,
  type RunningJob,
  type StoredPlan,
  toFailedRow,
  toSettledRow,
  type WriteAction,
} from './import-rows';
import type { ImportWriter, RevertingJob } from './import-target';
import { MenuImport } from './menu-import';
import { PastImport } from './past-import';

const TOPIC = 'import.step';
/** 1 回に進める時間。同じ列で待つほかの送信（予約の連絡など）を、これより長く待たせない */
const SLICE_MS = 4_000;
/** これだけ続けて失敗したら «失敗» にして、店舗に再開か取り消しを選んでもらう */
const MAX_ATTEMPTS = 5;
const REVERT_CHUNK = 200;
const DAY_MS = 86_400_000;

type Job = {
  id: string;
  kind: ImportTarget;
  store: RunningJob['store'];
  filePath: string;
  summary: JobSummary;
};

/**
 * #2194 取り込みと取り消しの実行。
 *
 * 【設計】
 * - 実行する内容（計画）は、始める時に 1 回だけ決めてファイルに残す。途中で計算し直すと、
 *   登録し終えた行を «すでにある» と読んで、別の計画になる。
 * - 数秒ずつ進め、残りは送信待ちの列に積み直す。途中でサーバーが入れ替わっても、
 *   `import_rows` に結果の無い行から続ける。
 */
@Injectable()
export class ImportRunner implements OnModuleInit {
  private readonly logger = new Logger(ImportRunner.name);
  private readonly writers: Record<ImportTarget, ImportWriter>;
  /** 同じ取り込みを続けて進める間、計画を読み直さない */
  private cached: { jobId: string; plan: StoredPlan } | null = null;

  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly files: ImportFiles,
    private readonly outbox: OutboxRegistry,
    private readonly dispatcher: OutboxDispatcher,
    private readonly audit: AuditService,
    private readonly guests: GuestImport,
    future: FutureImport,
    past: PastImport,
    menus: MenuImport,
  ) {
    this.writers = {
      guests,
      future_reservations: future,
      past_reservations: past,
      menus,
    };
  }

  onModuleInit(): void {
    this.outbox.handle(TOPIC, ({ payload, attempt }) =>
      this.step(String(payload.jobId), attempt),
    );
  }

  /** 状態を running にしたトランザクションの中で積む。確定した後に `kick` を呼ぶ */
  enqueue(tx: Tx, storeId: string, jobId: string): Promise<void> {
    return enqueueOutbox(tx, storeId, [
      { topic: TOPIC, payload: { jobId }, coalesceKey: jobId },
    ]);
  }
  kick = () => this.dispatcher.kick();

  writePlan(filePath: string, plan: StoredPlan): Promise<void> {
    return this.files.write(planPath(filePath), toBuffer(plan));
  }

  private async step(jobId: string, attempt: number): Promise<void> {
    const job = await this.find(jobId);
    if (!job) return;
    try {
      const isDone =
        job.summary.phase === 'revert'
          ? await this.revertSome(job)
          : await this.applySome(job);
      if (isDone) return;
    } catch (error) {
      this.logger.error(
        `IMPORT_STEP_FAILED ${jobId} ${error instanceof Error ? error.name : 'unknown'}`,
      );
      if (attempt < MAX_ATTEMPTS) throw error;
      await this.transaction.db.import_jobs.updateMany({
        where: { id: jobId, status: 'running' },
        data: { status: 'failed', ...revertWindow() },
      });
      return;
    }
    await this.transaction.run((tx) =>
      this.enqueue(tx, job.store.storeId, jobId),
    );
    this.kick();
  }

  private async find(jobId: string): Promise<Job | null> {
    const row = await this.transaction.db.import_jobs.findFirst({
      where: { id: jobId, status: 'running' },
      select: {
        id: true,
        file_path: true,
        column_map: true,
        summary: true,
        stores: {
          select: {
            id: true,
            organization_id: true,
            restaurant_id: true,
            timezone: true,
          },
        },
      },
    });
    const kind = (row?.column_map as { kind?: ImportTarget } | undefined)?.kind;
    if (!row?.file_path || !kind || !IMPORT_TARGETS.includes(kind)) return null;
    return {
      id: row.id,
      kind,
      filePath: row.file_path,
      summary: row.summary as JobSummary,
      store: {
        storeId: row.stores.id,
        organizationId: row.stores.organization_id,
        restaurantId: row.stores.restaurant_id,
        timezone: row.stores.timezone,
      },
    };
  }

  // ---- 取り込み ----

  private async applySome(found: Job): Promise<boolean> {
    const plan = await this.readPlan(found);
    const job: RunningJob = { ...found, plan, nowMs: Date.now() };
    const writer = this.writers[job.kind];
    const done = await this.prepare(job);
    const left = plan.actions
      .filter(isWrite)
      .filter((action) => !done.has(action.rowNo));
    const until = Date.now() + SLICE_MS;
    let at = 0;
    while (at < left.length && Date.now() < until) {
      const chunk = left.slice(at, at + writer.chunkSize);
      await this.applyChunk(writer, job, chunk);
      at += chunk.length;
    }
    if (at < left.length) return false;
    await this.removeUnlinkedGuests(job);
    await writer.finish?.(job);
    await this.transaction.run(async (tx) => {
      const failed = await tx.import_rows.count({
        where: { job_id: job.id, outcome: 'error' },
      });
      await tx.import_jobs.update({
        where: { id: job.id },
        data: { status: 'done', ...revertWindow() },
        select: { id: true },
      });
      await this.record(tx, job, 'import.finished', {
        kind: job.kind,
        create: found.summary.plan?.create ?? 0,
        updated: found.summary.plan?.updated ?? 0,
        failed,
      });
    });
    this.cached = null;
    await this.files.remove(planPath(found.filePath));
    return true;
  }

  /** #2393 店舗の変更を残して結び付けなかった顧客を、予約の無いまま一覧に残さない */
  private async removeUnlinkedGuests(job: RunningJob): Promise<void> {
    const kept = await this.transaction.db.import_rows.findMany({
      where: { job_id: job.id, issues: { array_contains: KEPT_ROW } },
      select: { row_no: true },
    });
    const ids = kept.flatMap(({ row_no: rowNo }) => {
      const link = job.plan.guestLinks[rowNo];
      return link && 'newGuest' in link
        ? [newGuestIdOf(job.id, link.newGuest)]
        : [];
    });
    if (ids.length > 0) await this.guests.remove(job, ids);
  }

  /** 予約と一緒に登録する顧客と、登録しない行の結果。すでに結果のある行番号を返す */
  private async prepare(job: RunningJob): Promise<Set<number>> {
    const { db } = this.transaction;
    const rows = await db.import_rows.findMany({
      where: { job_id: job.id },
      select: { row_no: true },
    });
    const done = new Set(rows.map((row) => row.row_no));
    // #2364 顧客は、どの行の結果よりも先に登録する。登録し終えたかは «登録する行の結果があるか» で見る。
    // «登録しない行の結果» まで数えると、途中で止まった後のやり直しで顧客を登録せず、その予約が失われる
    const isStarted = job.plan.actions.some(
      (action) => isWrite(action) && done.has(action.rowNo),
    );
    if (!isStarted)
      for (let at = 0; at < job.plan.newGuests.length; at += 500)
        await db.guests.createMany({
          data: job.plan.newGuests
            .slice(at, at + 500)
            .map((guest, index) =>
              toNewGuest(
                newGuestIdOf(job.id, at + index),
                job.store.organizationId,
                guest,
              ),
            ),
          skipDuplicates: true,
        });
    const settled = job.plan.actions
      .flatMap((action) => toSettledRow(job.id, action))
      .filter((row) => !done.has(row.row_no));
    for (let at = 0; at < settled.length; at += 2_000)
      await db.import_rows.createMany({
        data: settled.slice(at, at + 2_000),
        skipDuplicates: true,
      });
    return done;
  }

  /**
   * まとめて登録できなければ 1 行ずつ登録し、登録できない行だけを結果に残す。
   * #2364 一時的な失敗を結果に残すと、その行はやり直されず、予約が登録されないまま «完了» になる。
   * 投げ直して、後でこの行からやり直す（続けて失敗したときの扱いは `step`）
   */
  private async applyChunk(
    writer: ImportWriter,
    job: RunningJob,
    chunk: readonly WriteAction[],
  ): Promise<void> {
    try {
      await writer.apply(job, chunk);
      return;
    } catch (error) {
      this.logger.warn(
        `IMPORT_CHUNK_FAILED ${job.id} ${error instanceof Error ? error.name : 'unknown'} ${chunk[0].rowNo}-${chunk[chunk.length - 1].rowNo}`,
      );
    }
    for (const action of chunk) {
      try {
        await writer.apply(job, [action]);
      } catch (error) {
        if (!isRowFault(error)) throw error;
        await this.transaction.db.import_rows.createMany({
          data: [toFailedRow(job.id, action, 'WRITE_FAILED')],
          skipDuplicates: true,
        });
      }
    }
  }

  private async readPlan(job: Job): Promise<StoredPlan> {
    if (this.cached?.jobId === job.id) return this.cached.plan;
    const buffer = await this.files.read(planPath(job.filePath));
    if (!buffer) throw new Error('IMPORT_PLAN_MISSING');
    const plan = JSON.parse(buffer.toString('utf8')) as StoredPlan;
    this.cached = { jobId: job.id, plan };
    return plan;
  }

  // ---- 取り消し ----

  /** 取り消すと何件を削除し、何件を残すか */
  async planRevert(job: RevertingJob) {
    const { db } = this.transaction;
    const applied = await readApplied<object>(db, job.id);
    const idsOf = (type: 'created' | 'updated') =>
      applied.filter((row) => row.type === type).map((row) => row.targetId);
    const writer = this.writers[job.kind];
    const current = await writer.readCurrent(
      db,
      job.store,
      idsOf('created'),
      idsOf('updated'),
    );
    return { applied, ...planRevert(applied, current, writer.revertTogether) };
  }

  private async revertSome(job: Job): Promise<boolean> {
    const writer = this.writers[job.kind];
    const plan = await this.planRevert(job);
    const until = Date.now() + SLICE_MS;
    const rowNosOf = new Map<string, number[]>();
    for (const row of plan.applied)
      rowNosOf.set(row.targetId, [
        ...(rowNosOf.get(row.targetId) ?? []),
        row.rowNo,
      ]);
    // 戻した行には取り消し済みの記録を付け、次の回の計画に入れない。1 つの相手に 2 行ぶんの変更があれば一緒に戻す
    const settle = (ids: readonly string[]) =>
      this.transaction.db.import_rows.updateMany({
        where: {
          job_id: job.id,
          row_no: { in: ids.flatMap((id) => rowNosOf.get(id) ?? []) },
        },
        data: { reverted_at: new Date() },
      });
    const restoreIds = new Set(plan.restore.map((item) => item.id));
    const kept = plan.keep
      .map((item) => item.id)
      .filter((id) => !restoreIds.has(id));
    for (let at = 0; at < plan.removeIds.length; at += REVERT_CHUNK) {
      if (Date.now() > until) return false;
      const ids = plan.removeIds.slice(at, at + REVERT_CHUNK);
      await writer.remove(job, ids);
      await settle(ids);
    }
    const targets = [...restoreIds];
    for (let at = 0; at < targets.length; at += REVERT_CHUNK) {
      if (Date.now() > until) return false;
      const ids = new Set(targets.slice(at, at + REVERT_CHUNK));
      await writer.restore(
        job,
        plan.restore.filter((item) => ids.has(item.id)),
      );
      await settle([...ids]);
    }
    await writer.finishRevert?.(job);
    await this.removeNewGuests(job);
    await this.transaction.run(async (tx) => {
      await tx.import_jobs.update({
        where: { id: job.id },
        data: {
          status: 'reverted',
          file_path: null,
          decisions: {},
          summary: {
            ...job.summary,
            revert: {
              total: job.summary.revert?.total ?? 0,
              keep: kept.length,
            },
          },
        },
        select: { id: true },
      });
      // 取り消した取り込みの控えは使わない。客の情報を残さない
      await clearRecords(tx, [job.id]);
      await this.record(tx, job, 'import.reverted', { kind: job.kind });
    });
    await this.files.remove(job.filePath);
    return true;
  }

  /** 予約と一緒に登録した顧客。ほかの予約がある顧客は残す */
  private async removeNewGuests(job: Job): Promise<void> {
    const count = job.summary.newGuests ?? 0;
    for (let at = 0; at < count; at += REVERT_CHUNK)
      await this.guests.remove(
        job,
        Array.from({ length: Math.min(REVERT_CHUNK, count - at) }, (_, index) =>
          newGuestIdOf(job.id, at + index),
        ),
      );
  }

  record(
    tx: Tx,
    job: RevertingJob,
    action: string,
    detail: Record<string, string | number | boolean>,
  ): Promise<void> {
    return this.audit.record(
      tx,
      {
        organizationId: job.store.organizationId,
        storeId: job.store.storeId,
        action,
        targetType: 'import',
        targetId: job.id,
        detail,
      },
      IMPORT_ACTOR,
    );
  }

  // ---- 期限 ----

  /** 取り消しの期限を過ぎた取り込みから、ファイルと客の情報を削除する。確認だけで終えたものは丸ごと削除する */
  async purge(now = new Date()): Promise<number> {
    const { db } = this.transaction;
    const rows = await db.import_jobs.findMany({
      where: { expires_at: { lt: now }, status: { not: 'running' } },
      select: { id: true, status: true, file_path: true },
      orderBy: { expires_at: 'asc' },
      take: 200,
    });
    let purged = 0;
    for (const row of rows) {
      if (row.file_path && !(await this.files.remove(row.file_path))) continue;
      if (row.file_path) await this.files.remove(planPath(row.file_path));
      const isUnused = row.status === 'draft' || row.status === 'previewed';
      await this.transaction.run(async (tx) => {
        if (isUnused) {
          await tx.import_jobs.delete({ where: { id: row.id } });
          return;
        }
        await clearRecords(tx, [row.id]);
        await tx.import_jobs.update({
          where: { id: row.id },
          data: { file_path: null, decisions: {}, expires_at: null },
          select: { id: true },
        });
      });
      purged += 1;
    }
    return purged;
  }
}

/**
 * 行の内容が原因で、やり直しても登録できない失敗か。ほかの失敗（接続の切断・時間切れ・ロック待ち）は、
 * 後でやり直せば登録できる。種類の分からない失敗は、予約を失わないように «やり直す» 側に入れる
 */
function isRowFault(error: unknown): boolean {
  if (
    error instanceof HttpException ||
    error instanceof TypeError ||
    error instanceof RangeError ||
    // 値を DB に送る前に断られた（日付ではない・文字が壊れている）
    error instanceof Prisma.PrismaClientValidationError ||
    error instanceof Prisma.PrismaClientUnknownRequestError
  )
    return true;
  // 22: 値の形式・桁、23: 参照先・重複・検査の制約
  return /^2[23]/.test(readDbError(error)?.sqlState ?? '');
}

const planPath = (filePath: string) => `${filePath}.plan`;
const toBuffer = (value: object) => Buffer.from(JSON.stringify(value), 'utf8');
const revertWindow = () => ({
  finished_at: new Date(),
  expires_at: new Date(Date.now() + IMPORT_REVERT_DAYS * DAY_MS),
});
const clearRecords = (tx: Tx, jobIds: readonly string[]) =>
  tx.$executeRaw`
    UPDATE booking.import_rows SET record = NULL, applied = NULL, previous = NULL
    WHERE job_id = ANY(${[...jobIds]}::uuid[]) AND (record IS NOT NULL OR applied IS NOT NULL OR previous IS NOT NULL)`;
