import {
  applyDecorators,
  ExecutionContext,
  Injectable,
  UseGuards,
} from '@nestjs/common';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import type { Request } from 'express';
import { env } from '../config/env';
import { tooManyRequests } from './business-error';
import { hashSecret } from './secrets';

/**
 * #2194 回数の上限。
 *
 * ⚠️ 数はこの API の 1 台ごとに持つ。台数ぶんだけ緩くなるので、«当てられたら困るもの»
 * （PIN・確認コード）はこれに頼らず DB で数える。ここが守るのは «叩き続けられて遅くなる» こと。
 */
@Injectable()
export class ClientThrottlerGuard extends ThrottlerGuard {
  protected getTracker(request: Record<string, any>): Promise<string> {
    return Promise.resolve(clientKey(request as Request));
  }

  protected throwThrottlingException(
    _context: ExecutionContext,
    detail: { timeToExpire: number },
  ): Promise<void> {
    throw tooManyRequests('TOO_MANY_REQUESTS', 'too many requests', {
      retryAfterSeconds: Math.max(1, Math.ceil(detail.timeToExpire)),
    });
  }
}

/**
 * 客の口。確かめられたログインならその人ごと、ほかは IP ごと。
 * 鍵の文字だけで分けると、でたらめな鍵を毎回替えるだけで上限を抜けられる
 */
@Injectable()
export class GuestThrottlerGuard extends ClientThrottlerGuard {
  protected getTracker(request: Record<string, any>): Promise<string> {
    const user = request.user as { id?: string } | undefined;
    return Promise.resolve(
      user?.id ? `user:${user.id}` : `ip:${clientIp(request as Request)}`,
    );
  }
}

/** 認証情報があれば認証情報ごと、無ければ相手の IP ごとに数える。認証情報を確かめたあとに数えるエンドポイントにだけ使う */
function clientKey(request: Request): string {
  const authorization = request.headers.authorization;
  return authorization
    ? `key:${hashSecret(authorization).slice(0, 24)}`
    : `ip:${clientIp(request)}`;
}

/**
 * 相手の IP。`X-Forwarded-For` は左ほど相手が自由に書けるので、**右から**
 * «手前にいる自分たちの中継の数» だけ数えた所を読む（Cloud Run に直接つながる形なら 1）。
 */
export function clientIp(request: Request): string {
  const header = request.headers['x-forwarded-for'];
  const hops = String(Array.isArray(header) ? header.join(',') : (header ?? ''))
    .split(',')
    .map((hop) => hop.trim())
    .filter(Boolean);
  return (
    hops.at(-env.TRUSTED_PROXY_HOPS) ??
    request.socket?.remoteAddress ??
    'unknown'
  );
}

const limited = (
  limit: number,
  seconds: number,
  guard: typeof ClientThrottlerGuard = ClientThrottlerGuard,
) =>
  applyDecorators(
    UseGuards(guard),
    Throttle({ default: { limit, ttl: seconds * 1000 } }),
  );

/** 客が開く予約の口。空席の表示は連続で押されるので緩め */
export const ThrottleGuest = () => limited(60, 60, GuestThrottlerGuard);
/** 客の予約の確定・待ちの登録など、書き込む口 */
export const ThrottleGuestWrite = () => limited(10, 60, GuestThrottlerGuard);
/**
 * #2281 AI サービスからの接続。同じ AI サービスの利用者は、全員が同じ IP アドレスから届くため、上限を大きく取る。
 * 1 人ごと・1 接続ごとの上限は、道具の側（mcp/server/rate-limits.ts）で別に数える。
 *
 * 認証情報を確かめる前に数えるため、IP ごとに数える。Authorization の値で分けると、値を毎回変えるだけで上限を回避できる
 */
export const ThrottleAiService = (limit = 600) =>
  limited(limit, 60, GuestThrottlerGuard);
/** PIN・確認コード・招待の受諾など、当てられては困る口 */
export const ThrottleAuth = () => limited(20, 60);
/** 認証情報なしで受け付けるもの（端末の登録コード・招待の確認・起動用の値の引き換え）。IP ごとに数える */
export const ThrottlePublicAuth = () => limited(20, 60, GuestThrottlerGuard);
