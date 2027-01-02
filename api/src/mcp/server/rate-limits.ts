import { Inject, Injectable } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { tooManyRequests } from '../../core/business';

const MINUTE = 60_000;
const LIMITS = {
  /** 1 つの会話が、続けて空席を調べる程度 */
  read: { limit: 120, ttl: MINUTE },
  write: { limit: 30, ttl: 5 * MINUTE },
  /** 同じ IP アドレスからの合計。同じ AI サービスの利用者は同じ IP アドレスから届くため、1 人分より大きく取る */
  address_read: { limit: 300, ttl: MINUTE },
  address_write: { limit: 120, ttl: 5 * MINUTE },
} as const;

/**
 * #2281 道具の回数の上限。店舗向けは接続ごと、利用者向けは IP アドレス・AI サービスが知らせる匿名の利用者・連絡先ごとに数える。
 * 数は API の 1 台ごとに持つ（core/business/throttle.ts と同じ）。席の押さえすぎは、予約の処理の側で DB から数える
 */
@Injectable()
export class RateLimits {
  constructor(
    @Inject(ThrottlerStorage) private readonly storage: ThrottlerStorage,
  ) {}

  async take(kind: keyof typeof LIMITS, subject: string): Promise<void> {
    const { limit, ttl } = LIMITS[kind];
    const { isBlocked } = await this.storage.increment(
      `mcp:${kind}:${subject}`,
      ttl,
      limit,
      ttl,
      'mcp',
    );
    if (isBlocked) throw tooManyRequests('TOO_MANY_REQUESTS');
  }
}
