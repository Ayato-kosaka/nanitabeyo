import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import {
  type ImportContext,
  type ImportDecisions,
  type ImportJob,
  type ImportJobDetail,
  type ImportPreview,
  type ImportRevertPreview,
  type ImportStatus,
  IMPORT_TARGETS,
  type ImportTarget,
  type KeptRow,
  previewImportInput,
} from '@shared/contracts/imports';
import {
  type ColumnMap,
  IMPORT_REVERT_DAYS,
  readTable,
} from '@shared/domain/import';
import type { Request } from 'express';
import type {
  import_jobs,
  Prisma,
} from '../../../../../../shared/prisma/client';
import {
  AuditService,
  BusinessTransaction,
  conflict,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../../core/business';
import { ImportFiles, notAccepted } from './import-files';
import { ImportPlanner } from './import-planner';
import {
  isoDate,
  type JobSummary,
  KEPT_ROW,
  issueOf,
  REVERT_KEPT_ROW,
  targetIdOf,
  UNPUBLISHED_ROW,
} from './import-rows';
import { ImportRunner } from './import-runner';

const DAY_MS = 86_400_000;
/** 確認だけで終えたファイルを残す期間 */
const DRAFT_MS = DAY_MS;
const LIST_SIZE = 20;
const DB_KIND: Record<ImportTarget, string> = {
  guests: 'guests',
  future_reservations: 'reservations',
  past_reservations: 'reservations',
  menus: 'menus',
};
const json = (value: object) => value as Prisma.InputJsonObject;

/** #2194 ファイルからの取り込み。確認 → 実行 → 取り消し（14 日以内） */
@Injectable()
export class ImportsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly files: ImportFiles,
    private readonly planner: ImportPlanner,
    private readonly runner: ImportRunner,
    private readonly audit: AuditService,
  ) {}

  async context(store: StoreContext): Promise<ImportContext> {
    const [context, maps] = await Promise.all([
      this.planner.context(store),
      this.transaction.db.$queryRaw<{ kind: ImportTarget; map: ColumnMap }[]>`
        SELECT DISTINCT ON (column_map ->> 'kind') column_map ->> 'kind' AS kind, column_map AS map
        FROM booking.import_jobs
        WHERE store_id = ${store.storeId}::uuid AND status = 'done' AND column_map ? 'columns'
        ORDER BY column_map ->> 'kind', created_at DESC`,
    ]);
    return {
      ...context,
      lastColumnMaps: Object.fromEntries(
        maps.map(({ kind, map }) => [kind, map]),
      ),
      canImportMenus: store.restaurantId !== null,
      isPractice: store.isDemo,
    };
  }

  async list(store: StoreContext): Promise<ImportJob[]> {
    const rows = await this.transaction.db.import_jobs.findMany({
      where: {
        store_id: store.storeId,
        status: { in: ['running', 'done', 'failed', 'reverted'] },
      },
      orderBy: { created_at: 'desc' },
      take: LIST_SIZE,
    });
    return Promise.all(rows.map((row) => this.toJob(row)));
  }

  async get(store: StoreContext, id: string): Promise<ImportJobDetail> {
    const row = await this.find(store, id);
    const { db } = this.transaction;
    const isKept = { job_id: id, issues: { array_contains: KEPT_ROW } };
    const [failures, unpublishedItems, keptRows, kept, revertKept] =
      await Promise.all([
        db.import_rows.findMany({
          where: { job_id: id, outcome: 'error' },
          orderBy: { row_no: 'asc' },
          take: 100,
          select: { row_no: true, issues: true },
        }),
        db.import_rows.count({
          where: { job_id: id, issues: { array_contains: UNPUBLISHED_ROW } },
        }),
        db.import_rows.count({ where: isKept }),
        this.readKept(row, KEPT_ROW),
        this.readKept(row, REVERT_KEPT_ROW),
      ]);
    return {
      ...(await this.toJob(row)),
      unpublishedItems,
      keptRows,
      kept,
      revertKept,
      failures: failures.map((failure) => ({
        rowNo: failure.row_no,
        code: (failure.issues as { code: string }[])[0]?.code ?? 'WRITE_FAILED',
      })),
    };
  }

  /** 店舗の変更を残した行。名前と日時は、いまの値を読む（控えに客の情報を残さない） */
  private async readKept(
    job: import_jobs,
    mark: readonly { code: string }[],
  ): Promise<KeptRow[]> {
    const { db } = this.transaction;
    const rows = await db.import_rows.findMany({
      where: { job_id: job.id, issues: { array_contains: [...mark] } },
      orderBy: { row_no: 'asc' },
      take: 100,
      select: { row_no: true, issues: true, target_id: true },
    });
    const ids = rows.flatMap((row) => targetIdOf(row) ?? []);
    const where = { id: { in: ids } };
    type Shown = Pick<KeptRow, 'name' | 'booking'>;
    const shown = new Map<string, Shown>();
    if (ids.length > 0 && kindOf(job) === 'guests') {
      const select = { id: true, name: true };
      for (const guest of await db.guests.findMany({ where, select }))
        shown.set(guest.id, { name: guest.name, booking: null });
    } else if (ids.length > 0 && kindOf(job) === 'menus') {
      const items = await db.restaurant_menu_items.findMany({
        where,
        select: { id: true, name: true },
      });
      for (const item of items)
        shown.set(item.id, { name: item.name, booking: null });
    } else if (ids.length > 0) {
      const bookings = await db.reservations.findMany({
        where,
        select: {
          id: true,
          guest_name: true,
          service_date: true,
          start_at: true,
        },
      });
      for (const booking of bookings)
        shown.set(booking.id, {
          name: booking.guest_name,
          booking: {
            serviceDate: isoDate(booking.service_date)!,
            startMs: booking.start_at.getTime(),
          },
        });
    }
    return rows.flatMap((row) => {
      const target = shown.get(targetIdOf(row) ?? '');
      const fields = issueOf(row.issues, mark)?.fields ?? [];
      return target ? [{ rowNo: row.row_no, ...target, fields }] : [];
    });
  }

  async upload(
    store: StoreContext,
    userId: string,
    input: { kind: ImportTarget; fileName?: string },
    request: Request,
  ): Promise<ImportJobDetail> {
    assertRealStore(store);
    if (input.kind === 'menus' && !store.restaurantId)
      throw conflict('STORE_NOT_LINKED');
    const buffer = await this.files.take(request);
    const read = readTable(new Uint8Array(buffer), { kind: input.kind });
    if (!read.ok) throw notAccepted(read.reason, read.actual);
    const id = randomUUID();
    const path = this.files.pathOf(store.storeId, id);
    await this.files.write(path, buffer);
    await this.transaction.db.import_jobs.create({
      data: {
        id,
        store_id: store.storeId,
        kind: DB_KIND[input.kind],
        file_name: input.fileName ?? null,
        file_path: path,
        expires_at: new Date(Date.now() + DRAFT_MS),
        column_map: { kind: input.kind },
        created_by: userId,
      },
      select: { id: true },
    });
    return this.get(store, id);
  }

  async preview(
    store: StoreContext,
    id: string,
    decisions: ImportDecisions,
  ): Promise<ImportPreview> {
    const job = await this.find(store, id);
    if (job.status !== 'draft' && job.status !== 'previewed')
      throw conflict('ALREADY_EXISTS');
    const kind = kindOf(job);
    const planned = await this.planner.plan(
      store,
      kind,
      await this.readFile(job),
      decisions,
      Date.now(),
    );
    const { summary } = planned.plan;
    const { columnMap: _map, ...answers } = decisions;
    const next: JobSummary = {
      plan: summary,
      planKey: planned.planKey,
      newGuests: planned.stored.newGuests.length,
      total: summary.create + summary.updated + summary.unchanged,
    };
    const { count } = await this.transaction.db.import_jobs.updateMany({
      where: { id, status: { in: ['draft', 'previewed'] } },
      data: {
        status: 'previewed',
        column_map: json(planned.map),
        decisions: json(answers),
        summary: json(next),
      },
    });
    if (count === 0) throw conflict('IMPORT_PLAN_CHANGED');
    return {
      planKey: planned.planKey,
      summary,
      asks: planned.asks,
      menuChecks: planned.menuChecks,
      samples: planned.samples,
      newGuests: planned.stored.newGuests.length,
      missing: planned.plan.missingTargetIds.length,
      needsTaxAnswer: planned.needsTaxAnswer,
    };
  }

  /** 確認した内容のまま実行する。登録済みの内容が変わっていたら、もう一度確認してもらう */
  async run(
    store: StoreContext,
    userId: string,
    id: string,
    planKey: string,
  ): Promise<ImportJobDetail> {
    assertRealStore(store);
    const job = await this.find(store, id);
    if (job.status === 'failed') return this.resume(store, id);
    if (job.status !== 'previewed') throw conflict('IMPORT_PLAN_CHANGED');
    const { summary, stored, planKey: current } = await this.replan(store, job);
    if (planKey !== current) throw conflict('IMPORT_PLAN_CHANGED');
    if (!summary.isReady || !summary.isBalanced)
      throw unprocessable('IMPORT_NOT_READY', undefined, {
        reason: 'unanswered',
        ask: summary.ask,
      });
    await this.runner.writePlan(job.file_path!, stored);
    await this.start(store, id, ['previewed'], 'apply', async (tx) => {
      await tx.import_jobs.update({
        where: { id },
        data: {
          decisions: json({
            ...(job.decisions as object),
            rightsConfirmedBy: userId,
            rightsConfirmedAt: new Date().toISOString(),
          }),
        },
        select: { id: true },
      });
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'import.started',
        targetType: 'import',
        targetId: id,
        detail: {
          kind: kindOf(job),
          rows: summary.dataRows,
          create: summary.create,
          updated: summary.updated,
          hasConfirmedRights: true,
        },
      });
    });
    return this.get(store, id);
  }

  private async replan(store: StoreContext, job: import_jobs) {
    const decisions = previewImportInput.parse({
      ...(job.decisions as object),
      columnMap: job.column_map,
    });
    const planned = await this.planner.plan(
      store,
      kindOf(job),
      await this.readFile(job),
      decisions,
      Date.now(),
    );
    return { ...planned, summary: planned.plan.summary };
  }

  private async resume(
    store: StoreContext,
    id: string,
  ): Promise<ImportJobDetail> {
    await this.start(store, id, ['failed'], null);
    return this.get(store, id);
  }

  async revertPreview(
    store: StoreContext,
    id: string,
  ): Promise<ImportRevertPreview> {
    const job = await this.find(store, id);
    assertRevertible(job);
    const { summary } = await this.runner.planRevert({
      id,
      kind: kindOf(job),
      store,
    });
    return summary;
  }

  async revert(store: StoreContext, id: string): Promise<ImportJobDetail> {
    const job = await this.find(store, id);
    assertRevertible(job);
    const { summary } = await this.runner.planRevert({
      id,
      kind: kindOf(job),
      store,
    });
    const total = summary.remove + summary.restore;
    await this.start(store, id, ['done', 'failed'], 'revert', async (tx) => {
      await tx.import_jobs.update({
        where: { id },
        data: {
          summary: json({
            ...(job.summary as JobSummary),
            phase: 'revert',
            revert: { total, keep: summary.keepEdited + summary.keepInUse },
          }),
        },
        select: { id: true },
      });
      await this.audit.record(tx, {
        organizationId: store.organizationId,
        storeId: store.storeId,
        action: 'import.revert_started',
        targetType: 'import',
        targetId: id,
        detail: { kind: kindOf(job), ...summary },
      });
    });
    return this.get(store, id);
  }

  /** 1 つの店舗で同時に動かすのは 1 つだけ。2 つを重ねると、同じ客を 2 回登録しうる */
  private async start(
    store: StoreContext,
    id: string,
    from: ImportStatus[],
    phase: JobSummary['phase'] | null,
    alongside?: (tx: Tx) => Promise<void>,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`import:${store.storeId}`}, 0))`;
      const running = await tx.import_jobs.count({
        where: { store_id: store.storeId, status: 'running' },
      });
      if (running > 0) throw conflict('IMPORT_RUNNING');
      const { count } = await tx.import_jobs.updateMany({
        where: { id, store_id: store.storeId, status: { in: from } },
        data: { status: 'running', finished_at: null },
      });
      if (count === 0) throw conflict('IMPORT_PLAN_CHANGED');
      if (phase)
        await tx.$executeRaw`
          UPDATE booking.import_jobs SET summary = summary || jsonb_build_object('phase', ${phase}::text) WHERE id = ${id}::uuid`;
      await alongside?.(tx);
      await this.runner.enqueue(tx, store.storeId, id);
    });
    this.runner.kick();
  }

  /** 実行していない取り込みをやめる。ファイルも削除する */
  async discard(store: StoreContext, id: string): Promise<void> {
    const job = await this.find(store, id);
    const { count } = await this.transaction.db.import_jobs.deleteMany({
      where: { id, status: { in: ['draft', 'previewed'] } },
    });
    if (count === 0) throw conflict('ALREADY_EXISTS');
    if (job.file_path) await this.files.remove(job.file_path);
  }

  private async find(store: StoreContext, id: string): Promise<import_jobs> {
    const row = await this.transaction.db.import_jobs.findFirst({
      where: { id, store_id: store.storeId },
    });
    if (!row) throw notFound('NOT_FOUND');
    return row;
  }

  private async readFile(job: import_jobs): Promise<Buffer> {
    const buffer = job.file_path ? await this.files.read(job.file_path) : null;
    if (!buffer) throw notFound('NOT_FOUND');
    return buffer;
  }

  private async toJob(row: import_jobs): Promise<ImportJob> {
    const summary = row.summary as JobSummary;
    const isReverting = summary.phase === 'revert';
    const { db } = this.transaction;
    const [done, failedRows] = await Promise.all([
      row.status !== 'running'
        ? null
        : db.import_rows.count({
            where: isReverting
              ? { job_id: row.id, reverted_at: { not: null } }
              : {
                  job_id: row.id,
                  outcome: { in: ['created', 'updated', 'unchanged', 'error'] },
                },
          }),
      db.import_rows.count({ where: { job_id: row.id, outcome: 'error' } }),
    ]);
    return {
      id: row.id,
      kind: kindOf(row),
      status: row.status as ImportStatus,
      isReverting: row.status === 'running' && isReverting,
      fileName: row.file_name,
      createdMs: row.created_at.getTime(),
      finishedMs: row.finished_at?.getTime() ?? null,
      summary: summary.plan ?? null,
      progress:
        done === null
          ? null
          : {
              done,
              total: isReverting
                ? (summary.revert?.total ?? 0)
                : (summary.total ?? 0),
            },
      failedRows,
      revertUntilMs: isRevertible(row) ? row.expires_at!.getTime() : null,
      revertKeptRows:
        row.status === 'reverted' ? (summary.revert?.keep ?? 0) : 0,
    };
  }
}

const kindOf = (row: Pick<import_jobs, 'column_map'>): ImportTarget => {
  const { kind } = row.column_map as { kind?: ImportTarget };
  if (!kind || !IMPORT_TARGETS.includes(kind))
    throw new Error('IMPORT_KIND_MISSING');
  return kind;
};
const isRevertible = (
  row: Pick<import_jobs, 'status' | 'finished_at' | 'expires_at'>,
): boolean =>
  (row.status === 'done' || row.status === 'failed') &&
  row.finished_at !== null &&
  row.expires_at !== null &&
  Date.now() <
    Math.min(
      row.expires_at.getTime(),
      row.finished_at.getTime() + IMPORT_REVERT_DAYS * DAY_MS,
    );
function assertRevertible(row: import_jobs): void {
  if (!isRevertible(row)) throw conflict('IMPORT_NOT_REVERTIBLE');
}
/** 顧客は同じ事業者の店舗で共有する。練習用の店舗から、本物の顧客の一覧へ登録させない */
function assertRealStore(store: StoreContext): void {
  if (store.isDemo) throw conflict('STORE_IS_PRACTICE');
}
