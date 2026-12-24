type Bucket = { tokens: number; atMs: number };

/**
 * #2194 接続ごとの回数の上限（トークンバケット）。
 *
 * ⚠️ 数は API の 1 台ごとに持つので、台数が増えると緩くなる。守りたいのは «相手の作りの誤りで
 * 叩き続けられ、ほかの店舗が遅くなる» ことで、厳密な数ではない。
 */
export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  /** 使えたら null。使えなければ、何秒待てばよいか */
  take(
    key: string,
    { perSecond, burst }: { perSecond: number; burst: number },
    nowMs = Date.now(),
  ): number | null {
    const known = this.buckets.get(key);
    const tokens = known
      ? Math.min(
          burst,
          known.tokens + ((nowMs - known.atMs) / 1000) * perSecond,
        )
      : burst;
    if (tokens < 1) {
      this.buckets.set(key, { tokens, atMs: nowMs });
      return Math.max(1, Math.ceil((1 - tokens) / perSecond));
    }
    this.buckets.set(key, { tokens: tokens - 1, atMs: nowMs });
    if (this.buckets.size > 10_000) this.forgetIdle(nowMs);
    return null;
  }

  private forgetIdle(nowMs: number): void {
    for (const [key, { atMs }] of this.buckets) {
      if (nowMs - atMs > 60_000) this.buckets.delete(key);
    }
  }
}
