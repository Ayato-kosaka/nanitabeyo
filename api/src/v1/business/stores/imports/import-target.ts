import {
  type AppliedRow,
  type CurrentTarget,
  planRevert,
  type RevertPlan,
} from '@shared/domain/import';
import type { Tx } from '../../../../core/business';
import type { ImportStore, RunningJob, WriteAction } from './import-rows';

/** 登録する相手（顧客・予約・メニュー）ごとの書き方。計画と進み具合は ImportRunner が持つ */
export interface ImportWriter {
  /** 1 つのトランザクションで登録する行の数。1 のときは writer が自分でトランザクションを開く */
  readonly chunkSize: number;
  /** 取り消しで、一緒に戻す項目の組 */
  readonly revertTogether?: readonly (readonly string[])[];
  /** 取り消しで «登録した値» を `readCurrent` の値と比べる前に、書き方の違いをそろえる */
  comparable?(record: object): object;
  /**
   * 行を登録し、結果を `booking.import_rows` へ同じトランザクションで残す。
   * 例外を投げたら 1 行も登録しない（ImportRunner が 1 行ずつやり直す）
   */
  apply(job: RunningJob, actions: readonly WriteAction[]): Promise<void>;
  /** すべての行を登録した後に 1 回 */
  finish?(job: RunningJob): Promise<void>;
  /** 取り消しの前に、いまの値を読む */
  readCurrent(
    db: Tx,
    store: ImportStore,
    created: readonly string[],
    updated: readonly string[],
  ): Promise<CurrentTarget<object>[]>;
  /**
   * 取り消しを 1 回分進める。#2405 計画した後に店舗が変更した内容を戻さないように、対象をロックした後の値から
   * 計画し直す（`replan`）。終えた対象は、書き込みと同じトランザクションで `settle` に渡す
   */
  revert(
    job: RevertingJob,
    rows: readonly AppliedRow<object>[],
    settle: SettleReverted,
  ): Promise<void>;
  finishRevert?(job: RevertingJob): Promise<void>;
}
export type RevertingJob = Pick<RunningJob, 'id' | 'kind' | 'store'>;
/** 元に戻さずに残したもの。使用中の対象は `fields` が空 */
export type RevertKept = { id: string; fields: readonly string[] };
export type SettleReverted = (
  tx: Tx,
  ids: readonly string[],
  kept: readonly RevertKept[],
) => Promise<void>;

/** 登録した行といまの値から、取り消しで削除するもの・戻す項目・残す項目を決める */
export async function planRevertOf(
  db: Tx,
  writer: ImportWriter,
  { store }: RevertingJob,
  rows: readonly AppliedRow<object>[],
): Promise<RevertPlan<object>> {
  const idsOf = (type: 'created' | 'updated') =>
    rows.filter((row) => row.type === type).map((row) => row.targetId);
  const current = await writer.readCurrent(
    db,
    store,
    idsOf('created'),
    idsOf('updated'),
  );
  const applied = writer.comparable
    ? rows.map((row) => ({ ...row, after: writer.comparable!(row.after) }))
    : rows;
  return planRevert(applied, current, writer.revertTogether);
}
