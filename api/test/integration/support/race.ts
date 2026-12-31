import type { Tx } from '../../../src/core/business';
import type { TestApi } from './api';

/**
 * 複数の操作を、渡した順に同じ鍵の前に並べてから、同時に進める。
 * `hold` が鍵（または行）を取り、その間に操作を 1 つずつ始める。どの操作も鍵を待ったことを確かめるため、
 * 鍵を取らない操作を渡すと失敗する。`hold` の側の変更は、最初の操作の前に確定する
 */
export async function inOrder<T>(
  api: TestApi,
  hold: (tx: Tx) => Promise<unknown>,
  operations: readonly (() => Promise<T>)[],
): Promise<T[]> {
  const started: Promise<T>[] = [];
  await api.db.$transaction(
    async (tx) => {
      await hold(tx);
      for (const operate of operations) {
        started.push(operate());
        await waiting(tx, started.length);
      }
    },
    { timeout: 20_000 },
  );
  return Promise.all(started);
}

/** 鍵か行を待っている接続が、`count` 件になるまで待つ */
async function waiting(tx: Tx, count: number): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    // 接続の状態は、トランザクションの中で最初に読んだ内容が残る。毎回読み直す
    await tx.$queryRaw`SELECT pg_stat_clear_snapshot()::text`;
    const [row] = await tx.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row.count >= count) return;
    await new Promise((done) => setTimeout(done, 25));
  }
  throw new Error(`${count} 件目の操作が、鍵を待たずに進んだ`);
}
