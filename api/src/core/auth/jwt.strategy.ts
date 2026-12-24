import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, ExtractJwt } from 'passport-jwt';
import { env } from '../config/env';
import { SupabaseJwtPayload, RequestUser } from './auth.types';
import { JWT_STRATEGY } from './auth.constants';
import { extractBearerToken } from './auth.utils';
import { findVerificationKey, JwksKeyStore } from './supabase-keys';

/** `SUPABASE_URL` が無い環境では公開鍵を取りに行けないので、これまでどおり HS256 だけを受ける */
const jwks = env.SUPABASE_URL
  ? new JwksKeyStore(
      `${env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1/.well-known/jwks.json`,
    )
  : null;

@Injectable()
export class SupabaseJwtStrategy extends PassportStrategy(
  Strategy,
  JWT_STRATEGY,
) {
  constructor() {
    super({
      jwtFromRequest: ExtractJwt.fromExtractors([extractBearerToken]),
      ignoreExpiration: false,
      algorithms: ['ES256', 'HS256'],
      secretOrKeyProvider: (
        _request: unknown,
        token: string,
        done: (error: Error | null, key?: unknown) => void,
      ) => {
        findVerificationKey(token, {
          sharedSecret: env.SUPABASE_JWT_SECRET,
          jwks,
        }).then(
          (key) => done(key ? null : new Error('UNKNOWN_SIGNING_KEY'), key),
          (error: Error) => done(error),
        );
      },
    });
  }

  /**
   * payload → Nest user オブジェクトに変換
   * @throws UnauthorizedException token が匿名でも sub が空なら拒否
   */
  validate(payload: SupabaseJwtPayload): RequestUser {
    if (!payload?.sub) {
      throw new UnauthorizedException('Invalid token payload');
    }

    return {
      id: payload.sub,
      isAnonymous: payload.is_anonymous,
      email: payload.email,
      role: payload.role,
      rawClaims: payload,
    };
  }
}
