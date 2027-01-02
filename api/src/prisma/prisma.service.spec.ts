// api/src/prisma/prisma.service.spec.ts
//
// #2194 DB との接続が切れたあと、API を再起動しなくても書き込みが再開することを固定する。
// 本物の Postgres を切断する確認は test/integration/db-reconnect.int-spec.ts にある。

import { Logger } from '@nestjs/common';
import { PrismaService } from './prisma.service';

const LOST = new Error('read ECONNRESET');

/** 接続を作らずに、withTransaction の判断だけを動かす */
const serviceWith = ($transaction: jest.Mock): PrismaService =>
  Object.assign(Object.create(PrismaService.prototype), {
    logger: new Logger('PrismaService'),
    circuitOpenUntil: 0,
    consecutiveConnFails: 0,
    lastConnFailAt: -1,
    prisma: { $transaction },
  });

const write = (service: PrismaService) =>
  service.withTransaction(() => Promise.resolve('written'));

describe('PrismaService.withTransaction', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('接続が 1 回切れても、次の書き込みは成功する', async () => {
    const service = serviceWith(
      jest.fn().mockRejectedValueOnce(LOST).mockResolvedValue('written'),
    );
    await expect(write(service)).rejects.toBe(LOST);
    await expect(write(service)).resolves.toBe('written');
  });

  it('切断が続く間は試行を控え、時間が過ぎたら再び接続する', async () => {
    const $transaction = jest
      .fn()
      .mockRejectedValueOnce(LOST)
      .mockRejectedValueOnce(LOST)
      .mockResolvedValue('written');
    const service = serviceWith($transaction);
    await expect(write(service)).rejects.toBe(LOST);
    jest.advanceTimersByTime(1);
    await expect(write(service)).rejects.toBe(LOST);
    await expect(write(service)).rejects.toThrow('DB circuit open');
    expect($transaction).toHaveBeenCalledTimes(2);

    jest.advanceTimersByTime(6_000);
    await expect(write(service)).resolves.toBe('written');
  });

  it('1 回の切断で多数の処理が同時に失敗しても、次の書き込みは断らない', async () => {
    const $transaction = jest.fn().mockResolvedValue('written');
    for (let i = 0; i < 20; i++) $transaction.mockRejectedValueOnce(LOST);
    const service = serviceWith($transaction);
    await Promise.allSettled(Array.from({ length: 20 }, () => write(service)));

    await expect(write(service)).resolves.toBe('written');
  });

  it('切断が長く続いても、控える時間は 16 秒を超えない', async () => {
    const $transaction = jest.fn().mockRejectedValue(LOST);
    const service = serviceWith($transaction);
    for (let i = 0; i < 12; i++) {
      jest.advanceTimersByTime(16_000);
      await expect(write(service)).rejects.toBe(LOST);
    }
  });

  it('接続と関係の無い失敗では、試行を控えない', async () => {
    const service = serviceWith(
      jest
        .fn()
        .mockRejectedValueOnce(new Error('Unique constraint failed'))
        .mockRejectedValueOnce(new Error('Unique constraint failed'))
        .mockResolvedValue('written'),
    );
    await expect(write(service)).rejects.toThrow('Unique');
    await expect(write(service)).rejects.toThrow('Unique');
    await expect(write(service)).resolves.toBe('written');
  });
});
