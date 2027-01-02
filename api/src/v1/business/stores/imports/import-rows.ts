import type {
  AppliedRow,
  ColumnMap,
  GuestRecord,
  PlanAction,
  PlanSummary,
  PreviousRow,
} from '@shared/domain/import';
import type { GuestLink } from '@shared/domain/import';
import type { ImportTarget } from '@shared/contracts/imports';
import { Prisma } from '../../../../../../shared/prisma/client';
import type { StoreContext, Tx } from '../../../../core/business';
import { uuidFrom } from '../../../../core/business/content-hash';

/** 実行する内容。ファイルの隣に置き、完了したら削除する */
export type StoredPlan = {
  actions: readonly PlanAction<object>[];
  guestLinks: Readonly<Record<number, GuestLink>>;
  /** 確認の時点で結び付いていた顧客。この記録が無い取り込みでは比べない */
  guestsBefore?: Readonly<Record<number, string | null>>;
  newGuests: readonly GuestRecord[];
};
export type WriteAction<R = object> = Extract<
  PlanAction<R>,
  { type: 'create' | 'update' | 'unchanged' }
>;
export const isWrite = <R>(action: PlanAction<R>): action is WriteAction<R> =>
  action.type === 'create' ||
  action.type === 'update' ||
  action.type === 'unchanged';

export type ImportStore = Pick<
  StoreContext,
  'storeId' | 'organizationId' | 'restaurantId' | 'timezone'
>;
export type RunningJob = {
  id: string;
  kind: ImportTarget;
  store: ImportStore;
  plan: StoredPlan;
  nowMs: number;
};
export type JobSummary = {
  plan?: PlanSummary;
  planKey?: string;
  newGuests?: number;
  /** 登録する行の数 */
  total?: number;
  phase?: 'apply' | 'revert';
  revert?: { total: number; keep: number };
};

/** 同じ取り込みを途中からやり直しても、同じ行を 2 回作らない */
export const createdIdOf = (jobId: string, rowNo: number) =>
  uuidFrom('import', jobId, rowNo);
export const newGuestIdOf = (jobId: string, index: number) =>
  uuidFrom('import_guest', jobId, index);
export const guestIdOf = (
  job: Pick<RunningJob, 'id' | 'plan'>,
  rowNo: number,
): string | null => {
  const link = job.plan.guestLinks[rowNo];
  if (!link) return null;
  return 'guestId' in link ? link.guestId : newGuestIdOf(job.id, link.newGuest);
};

const json = (value: object) => value as Prisma.InputJsonObject;
/** 非公開で登録した（または非公開のまま残した）料理の行。`import_rows.issues` に残す */
export const UNPUBLISHED_ROW = [{ code: 'UNPUBLISHED' }];
/** #2393 確認の画面を開いた後に店舗が変更したため、更新しなかった項目がある行。項目の名前は `fields` に残す */
export const KEPT_ROW = [{ code: 'STORE_EDITED' }];
/** #2405 登録できなかった行のうち、一部の項目は更新した行。取り消しで元に戻す */
const PARTLY_ROW = [{ code: 'PARTLY_UPDATED' }];
/** #2405 取り込みの後に店舗が変更した・使用しているため、取り消しで元に戻さなかった行 */
export const REVERT_KEPT_ROW = [{ code: 'REVERT_KEPT' }];
/** `targetId` は、失敗した行だけに残す（失敗した行の `target_id` は、表の制約で空にする） */
type RowIssue = { code: string; fields?: string[]; targetId?: string };
export const issueOf = (
  issues: Prisma.JsonValue,
  [{ code }]: readonly { code: string }[],
): RowIssue | undefined =>
  (issues as RowIssue[]).find((issue) => issue.code === code);
/** 行が指す相手。失敗した行は、控えに残した番号を使う */
export const targetIdOf = (row: {
  target_id: string | null;
  issues: Prisma.JsonValue;
}): string | null =>
  row.target_id ??
  (row.issues as RowIssue[]).find(({ targetId }) => targetId)?.targetId ??
  null;
/** 実際に書いた内容。`record` はファイルの内容のまま残し、次に取り込むときの比較に使う */
export type Applied = {
  patch: object;
  before: object;
  isKeptUnpublished?: boolean;
  /** 店舗の変更を残し、更新しなかった項目 */
  kept?: readonly string[];
};
const OUTCOMES = {
  create: 'created',
  update: 'updated',
  unchanged: 'unchanged',
} as const;

/** 行の結果。`applied` は、ほかの人が先に変更していた項目を除き、登録時に変えた値を反映したもの */
export function toRowData(
  jobId: string,
  action: WriteAction,
  applied?: Applied,
): Prisma.import_rowsCreateManyInput {
  const written =
    applied ??
    (action.type === 'update'
      ? { patch: action.patch, before: action.before }
      : { patch: action.record, before: {} });
  return {
    job_id: jobId,
    row_no: action.rowNo,
    row_key: action.key,
    outcome: OUTCOMES[action.type],
    target_id:
      action.type === 'create'
        ? createdIdOf(jobId, action.rowNo)
        : action.targetId,
    record: json(action.record),
    ...(action.type === 'create' ? { applied: json(written.patch) } : {}),
    ...(action.type === 'update'
      ? { applied: json(written.patch), previous: json(written.before) }
      : {}),
    issues: [
      ...(applied?.isKeptUnpublished ? UNPUBLISHED_ROW : []),
      ...(applied?.kept?.length
        ? [{ ...KEPT_ROW[0], fields: [...applied.kept] }]
        : []),
    ],
  };
}

/** 登録できなかった行。店舗の変更を残した項目と、更新した一部の項目は、失敗の理由と別に残す */
export function toFailedRow(
  jobId: string,
  action: WriteAction,
  code: string,
  { patch, before, kept = [] }: Applied = { patch: {}, before: {} },
): Prisma.import_rowsCreateManyInput {
  const targetId = action.type === 'update' ? action.targetId : undefined;
  const isPartly = targetId !== undefined && Object.keys(patch).length > 0;
  return {
    job_id: jobId,
    row_no: action.rowNo,
    row_key: action.key,
    outcome: 'error',
    issues: [
      { code },
      ...(targetId && kept.length > 0
        ? [{ ...KEPT_ROW[0], fields: [...kept], targetId }]
        : []),
      ...(isPartly ? [{ ...PARTLY_ROW[0], targetId }] : []),
    ],
    ...(isPartly ? { applied: json(patch), previous: json(before) } : {}),
  };
}

/** 登録しない行（前の行とまとめた・取り込まない）の結果 */
export function toSettledRow(
  jobId: string,
  action: PlanAction<object>,
): Prisma.import_rowsCreateManyInput[] {
  if (action.type === 'into_row')
    return [
      {
        job_id: jobId,
        row_no: action.rowNo,
        row_key: action.key,
        outcome: 'merged',
        merged_into_row_no: action.intoRowNo,
      },
    ];
  if (action.type === 'skip')
    return [
      {
        job_id: jobId,
        row_no: action.rowNo,
        outcome: 'skipped',
        skip_reason: action.reason,
      },
    ];
  return [];
}

/** 同じ見出しのファイルを前に取り込んだときの、行ごとの最後の内容。更新した所だけを変えるために使う */
export async function readPrevious<R>(
  db: Tx,
  storeId: string,
  map: ColumnMap,
): Promise<PreviousRow<R>[]> {
  const rows = await db.$queryRaw<
    { row_no: number; row_key: string; target_id: string; record: R }[]
  >`
    SELECT DISTINCT ON (r.row_key) r.row_no, r.row_key, r.target_id, r.record
    FROM booking.import_jobs j JOIN booking.import_rows r ON r.job_id = j.id
    WHERE j.store_id = ${storeId}::uuid AND j.status = 'done'
      AND j.column_map ->> 'kind' = ${map.kind} AND j.column_map ->> 'signature' = ${map.signature}
      AND r.target_id IS NOT NULL AND r.row_key IS NOT NULL AND r.record IS NOT NULL
    ORDER BY r.row_key, j.finished_at DESC`;
  return rows.map((row) => ({
    rowNo: row.row_no,
    key: row.row_key,
    targetId: row.target_id,
    record: row.record,
  }));
}

export async function readApplied<R>(
  db: Tx,
  jobId: string,
): Promise<AppliedRow<R>[]> {
  const rows = await db.import_rows.findMany({
    where: {
      job_id: jobId,
      reverted_at: null,
      OR: [
        { outcome: { in: ['created', 'updated'] } },
        { outcome: 'error', issues: { array_contains: PARTLY_ROW } },
      ],
    },
    orderBy: { row_no: 'asc' },
    select: {
      row_no: true,
      target_id: true,
      outcome: true,
      applied: true,
      previous: true,
      issues: true,
    },
  });
  return rows.map((row) => ({
    rowNo: row.row_no,
    targetId: targetIdOf(row)!,
    type: row.outcome === 'created' ? 'created' : 'updated',
    after: (row.applied ?? {}) as Partial<R>,
    before: (row.previous ?? {}) as Partial<R>,
  }));
}

export const uuids = (ids: readonly string[]) =>
  Prisma.sql`${[...ids]}::uuid[]`;
export const texts = (values: readonly string[]) =>
  Prisma.sql`${[...values]}::text[]`;
export const isoDate = (date: Date | null) =>
  date?.toISOString().slice(0, 10) ?? null;
