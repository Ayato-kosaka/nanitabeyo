import type { CurrentTarget, RevertPlan } from '@shared/domain/import';
import type { Tx } from '../../../../core/business';
import type { ImportStore, RunningJob, WriteAction } from './import-rows';

/** 登録する相手（顧客・予約・メニュー）ごとの書き方。計画と進み具合は ImportRunner が持つ */
export interface ImportWriter {
  /** 1 つのトランザクションで登録する行の数。1 のときは writer が自分でトランザクションを開く */
  readonly chunkSize: number;
  /** 取り消しで、一緒に戻す項目の組 */
  readonly revertTogether?: readonly (readonly string[])[];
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
  /** 取り消しを 1 回分進める。`import_rows.reverted_at` の更新は呼ぶ側が行う */
  remove(job: RevertingJob, ids: readonly string[]): Promise<void>;
  restore(
    job: RevertingJob,
    items: RevertPlan<object>['restore'],
  ): Promise<void>;
  finishRevert?(job: RevertingJob): Promise<void>;
}
export type RevertingJob = Pick<RunningJob, 'id' | 'kind' | 'store'>;
