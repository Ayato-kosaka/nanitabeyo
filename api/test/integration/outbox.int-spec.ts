import { randomUUID } from 'node:crypto';
import {
  enqueueOutbox,
  LedgerWriter,
  OutboxDispatcher,
  OutboxPermanentError,
  OutboxRegistry,
  type OutboxMessage,
} from '../../src/core/ledger';
import {
  BusinessContextService,
  BusinessTransaction,
} from '../../src/core/business';
import { CloudTasksService } from '../../src/core/cloud-tasks/cloud-tasks.service';
import { AppLoggerService } from '../../src/core/logger/logger.service';
import { startTestApi, type TestApi } from './support/api';
import { createTestStore, type TestStore } from './support/store';

let api: TestApi;
let store: TestStore;
const sent: OutboxMessage[] = [];
/** topic ごとに «次の送信で投げるもの» */
let failWith: Error | null = null;

beforeAll(async () => {
  api = await startTestApi();
  const registry = api.get(OutboxRegistry);
  registry.plan(({ command, storeId }) =>
    command.type === 'reservation.create' && storeId === store.storeId
      ? [{ topic: 'test.confirm', payload: { id: command.id } }]
      : [],
  );
  for (const topic of ['test.confirm', 'test.stock']) {
    registry.handle(topic, async (message) => {
      if (failWith) throw failWith;
      await new Promise((resolve) => setTimeout(resolve, 5));
      sent.push(message);
    });
  }
});
afterAll(() => api?.close());
beforeEach(async () => {
  store = await createTestStore(api);
  sent.length = 0;
  failWith = null;
});

const enqueue = (
  topic: string,
  payload: { n: number },
  coalesceKey: string | null = null,
) =>
  api
    .get(BusinessTransaction)
    .run((tx) =>
      enqueueOutbox(tx, store.storeId, [{ topic, payload, coalesceKey }]),
    );
const drain = () => api.get(OutboxDispatcher).drain();
const rows = () =>
  api.db.outbox.findMany({
    where: { store_id: store.storeId },
    orderBy: { id: 'asc' },
  });

describe('外へ送るもの', () => {
  it('予約が入ると送られる。同じ操作の送り直しでは増えない', async () => {
    const mutation = store.mutation(store.newReservation());
    for (let i = 0; i < 3; i += 1) {
      await store.staff.call('post', store.path('/mutations'), mutation);
    }
    await drain();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      storeId: store.storeId,
      topic: 'test.confirm',
      attempt: 1,
    });
    // 予約の変更では、連絡・顧客・配席の送信も一緒に積まれる。ここで数えるのは、この試験が足した送信だけ
    expect(
      (await rows())
        .filter((row) => row.topic === 'test.confirm')
        .map((row) => row.status),
    ).toEqual(['sent']);
  });

  it('台帳の書き込みが断られたら、何も積まない', async () => {
    await api.get(LedgerWriter).write({
      storeId: store.storeId,
      mutationId: randomUUID(),
      serviceDate: '2020-01-01',
      channel: 'staff',
      actor: { kind: 'system', job: 'test' },
      command: { type: 'reservation.action', id: randomUUID(), action: 'seat' },
    });
    expect(await rows()).toHaveLength(0);
  });

  it('同じ対象の古い送信は、最新の中身に置き換わる', async () => {
    await enqueue('test.stock', { n: 1 }, 'day-1');
    await enqueue('test.stock', { n: 2 }, 'day-1');
    await enqueue('test.stock', { n: 9 }, 'day-2');
    await drain();
    expect(sent.map((message) => message.payload.n)).toEqual([2, 9]);
  });

  it('失敗したら間を空けてやり直す。その間に新しいものが積まれたら、古いほうは送らない', async () => {
    failWith = new Error('相手の返事: 山田 花子');
    await enqueue('test.stock', { n: 1 }, 'day-1');
    await drain();
    const [failed] = await rows();
    expect(failed).toMatchObject({
      status: 'pending',
      attempts: 1,
      last_error: 'Error',
    });
    expect(failed.next_attempt_at.getTime()).toBeGreaterThan(
      Date.now() + 20_000,
    );
    failWith = null;
    await drain();
    expect(sent).toHaveLength(0);
    await api.db.outbox.updateMany({
      where: { store_id: store.storeId },
      data: { next_attempt_at: new Date(0) },
    });
    await drain();
    expect(sent.map((message) => message.attempt)).toEqual([2]);
  });

  it('失敗を記録する瞬間に新しい送信が確定しても、残りの送信を止めない', async () => {
    let committed: Promise<unknown> | null = null;
    api.get(OutboxRegistry).handle('test.race', async () => {
      // 残った n: 2 は、後の試験の drain も取り出す。そこでは何もしない
      if (committed) return;
      await new Promise<void>((inserted) => {
        committed = api.get(BusinessTransaction).run(async (tx) => {
          await enqueueOutbox(tx, store.storeId, [
            { topic: 'test.race', payload: { n: 2 }, coalesceKey: 'k' },
          ]);
          inserted();
          await new Promise((resolve) => setTimeout(resolve, 300));
        });
      });
      throw new Error('down');
    });
    await enqueue('test.race', { n: 1 }, 'k');
    await enqueue('test.confirm', { n: 3 });
    await drain();
    await committed;
    expect(sent).toMatchObject([{ payload: { n: 3 } }]);
    expect(await rows()).toMatchObject([
      { status: 'superseded', payload: { n: 1 } },
      { status: 'sent', payload: { n: 3 } },
      { status: 'pending', payload: { n: 2 } },
    ]);
  });

  it('直しても通らない失敗は、やり直さずに止める。送る先の無いものも同じ', async () => {
    failWith = new OutboxPermanentError('ADDRESS_NOT_FOUND', 404);
    await enqueue('test.stock', { n: 1 });
    await enqueue('test.unknown', { n: 1 });
    await drain();
    expect(await rows()).toEqual([
      expect.objectContaining({
        status: 'failed',
        last_error: 'ADDRESS_NOT_FOUND',
        last_status_code: 404,
      }),
      expect.objectContaining({ status: 'failed', last_error: 'NO_HANDLER' }),
    ]);
  });

  it('遅い処理は、ほかの送信を待たせない。1 件ずつ取り出し、順番を待つ処理を «送信中» にしない', async () => {
    let answer = () => {};
    const waiting = new Promise<void>((done) => (answer = done));
    const read: unknown[] = [];
    api.get(OutboxRegistry).handle(
      'test.slow',
      async ({ payload }) => {
        read.push(payload.n);
        await waiting;
      },
      { isSlow: true },
    );
    for (const n of [1, 2, 3]) await enqueue('test.slow', { n });
    await enqueue('test.stock', { n: 4 });
    const draining = drain();
    for (let i = 0; i < 100 && (!sent.length || !read.length); i += 1)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent).toMatchObject([{ payload: { n: 4 } }]);
    expect(read).toEqual([1]);
    expect((await rows()).map((row) => row.status)).toEqual([
      'sending',
      'pending',
      'pending',
      'sent',
    ]);
    answer();
    expect(await draining).toBeGreaterThanOrEqual(4);
    expect(read).toEqual([1, 2, 3]);
  });

  it('何台で同時に送っても、1 件は 1 回', async () => {
    for (let n = 0; n < 45; n += 1) await enqueue('test.stock', { n });
    const { db } = api.get(BusinessTransaction);
    // 1 台の中では 1 つしか走らないので、«別の台» を 3 台ぶん作る
    const others = Array.from(
      { length: 3 },
      () =>
        new OutboxDispatcher(
          api.get(BusinessTransaction),
          api.get(OutboxRegistry),
          api.get(BusinessContextService),
          api.get(CloudTasksService),
          api.get(AppLoggerService),
        ),
    );
    await Promise.all(others.map((dispatcher) => dispatcher.drain()));
    expect(sent.map((message) => message.payload.n).sort(byNumber)).toEqual(
      Array.from({ length: 45 }, (_, n) => n),
    );
    expect(
      await db.outbox.count({
        where: { store_id: store.storeId, status: 'sent' },
      }),
    ).toBe(45);
  });
});

const byNumber = (a: unknown, b: unknown) => Number(a) - Number(b);
