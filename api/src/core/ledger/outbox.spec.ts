jest.mock('../config/env', () => ({
  env: { BOOKING_OUTBOX_DISPATCH: 'inline' },
}));
jest.mock('../cloud-tasks/cloud-tasks.service', () => ({}));

import { OutboxDispatcher, OutboxRegistry } from './outbox';

/** 1 件も積まれていない DB。問い合わせた回数だけを見る */
const setUp = (claim = jest.fn().mockResolvedValue([])) => {
  const dispatcher = new OutboxDispatcher(
    { db: { $queryRaw: claim } } as never,
    new OutboxRegistry(),
    {} as never,
    {} as never,
    { error: jest.fn(), warn: jest.fn() } as never,
  );
  return { dispatcher, claim };
};

describe('OutboxDispatcher の停止', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('時刻を指定した起動は、その時刻に 1 回だけ動く', async () => {
    const { dispatcher, claim } = setUp();
    dispatcher.kickAfter(61_000);
    await jest.advanceTimersByTimeAsync(60_999);
    expect(claim).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(60_000);
    expect(claim).toHaveBeenCalledTimes(1);
  });

  it('停止したあとは、残っていた起動も新しい起動も DB に触れない', async () => {
    const { dispatcher, claim } = setUp();
    dispatcher.kickAfter(61_000);
    await dispatcher.onModuleDestroy();
    dispatcher.kick();
    await jest.advanceTimersByTimeAsync(120_000);
    expect(claim).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('停止するときは、処理中の送信が終わるのを待つ', async () => {
    let answer = (_rows: never[]) => {};
    const { dispatcher } = setUp(
      jest.fn(() => new Promise<never[]>((resolve) => (answer = resolve))),
    );
    dispatcher.kick();
    let isStopped = false;
    const stopping = dispatcher
      .onModuleDestroy()
      .then(() => (isStopped = true));
    await jest.advanceTimersByTimeAsync(0);
    expect(isStopped).toBe(false);
    answer([]);
    await stopping;
  });
});
