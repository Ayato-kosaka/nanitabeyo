import {
  createParamDecorator,
  type ExecutionContext,
  Injectable,
} from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { BookingChannel } from '@shared/domain/availability';
import type { ReservationSource } from '@shared/domain/ledger/types';
import type { Request } from 'express';
import { JWT_STRATEGY, REQ_USER_KEY } from '../../core/auth/auth.constants';
import type { RequestUser } from '../../core/auth/auth.types';
import type { ActorContext } from '../../core/business';
import { hashVisitor } from '../../core/business/secrets';
import { clientIp } from '../../core/business/throttle';
import { APP_LANGUAGE_HEADER } from '../../core/request-id/request-id.constants';
import { languageOf } from './translate';

/** 予約をしようとしている相手。客の画面・AI・電話の違いは、ここにだけ出る */
export type GuestCaller = {
  channel: Extract<BookingChannel, 'web' | 'ai'>;
  actor: Extract<ActorContext, { kind: 'guest' | 'guest_ai' | 'voice_ai' }>;
  /** 省くと、客の画面から（店のページか、店のサイトか） */
  source?: ReservationSource;
  /** 荒らしを数えるための «同じ相手» の印。通話なら通話の ID */
  visitor: string;
  language: string;
};

/** 一般向けアプリの利用者。店舗ページ・AI サービス・電話からは null */
export const userIdOf = ({ actor }: Pick<GuestCaller, 'actor'>) =>
  'userId' in actor ? actor.userId : null;

/**
 * ログインしていれば «誰か» を読み、していなければそのまま通す。
 * 期限の切れた鍵でも断らない（店のサイトから開いた人が、昔のログインのせいで予約できなくなるため）
 */
@Injectable()
export class OptionalGuestAuthGuard extends AuthGuard(JWT_STRATEGY) {
  override handleRequest<TUser>(_error: unknown, user: TUser): TUser {
    return (user || undefined) as TUser;
  }
}

/** `@Caller()` — OptionalGuestAuthGuard と一緒に使う */
export const Caller = createParamDecorator(
  (_: unknown, context: ExecutionContext): GuestCaller => {
    const request = context.switchToHttp().getRequest<Request>();
    const user = (request as unknown as Record<string, unknown>)[
      REQ_USER_KEY
    ] as RequestUser | undefined;
    const isTrusted = user !== undefined && user.isFromTrustedIssuer !== false;
    return {
      channel: 'web',
      actor: { kind: 'guest', userId: isTrusted ? user.id : null },
      visitor: hashVisitor(clientIp(request)),
      // アプリは画面の言語を x-app-language で送る（端末の言語と違うことがある）
      language: languageOf(
        request.header(APP_LANGUAGE_HEADER) ??
          request.headers['accept-language'],
      ),
    };
  },
);
