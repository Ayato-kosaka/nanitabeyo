import { RateLimiter } from './rate-limit';

describe('接続ごとの回数の上限', () => {
  const limit = { perSecond: 2, burst: 3 };

  it('続けて呼べるのは burst 回までで、超えたら待つ秒数を返す', () => {
    const limiter = new RateLimiter();
    const take = () => limiter.take('a', limit, 1_000);
    expect([take(), take(), take()]).toEqual([null, null, null]);
    expect(take()).toBe(1);
  });

  it('時間が経つと perSecond の割合で回復し、burst を超えて貯まらない', () => {
    const limiter = new RateLimiter();
    for (let i = 0; i < 3; i++) limiter.take('a', limit, 0);
    expect(limiter.take('a', limit, 400)).toBe(1);
    expect(limiter.take('a', limit, 500)).toBeNull();
    const later = [0, 1, 2, 3].map(() => limiter.take('a', limit, 60_000));
    expect(later).toEqual([null, null, null, 1]);
  });

  it('ほかの接続の回数に影響しない', () => {
    const limiter = new RateLimiter();
    for (let i = 0; i < 4; i++) limiter.take('a', limit, 0);
    expect(limiter.take('b', limit, 0)).toBeNull();
  });
});
