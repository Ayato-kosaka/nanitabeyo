import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy, ExtractJwt } from 'passport-jwt';
import { env } from '../config/env';
import { SupabaseJwtPayload, RequestUser } from './auth.types';
import { JWT_STRATEGY } from './auth.constants';
import { extractBearerToken } from './auth.utils';
import {
  findVerificationKey,
  JwksKeyStore,
  resolveIssuers,
} from './supabase-keys';

const issuers = resolveIssuers(env);
const jwks = issuers[0]
  ? new JwksKeyStore(`${issuers[0]}/.well-known/jwks.json`)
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
    // #2194 外部アプリ（OAuth クライアント）用に発行されたトークンは、本人のログインではない
    if (payload.client_id) {
      throw new UnauthorizedException('Invalid token payload');
    }

    return {
      id: payload.sub,
      isAnonymous: payload.is_anonymous,
      email: payload.email,
      role: payload.role,
      isFromTrustedIssuer: isFromTrustedIssuer(payload),
      rawClaims: payload,
    };
  }
}

/**
 * 発行者と宛先が、自分のプロジェクトのログインのものか。
 *
 * 【設計】ここで断らず印だけ付ける。一般向けの口は出荷済みのアプリが使っていて、
 * `SUPABASE_URL` の入れ違い 1 つで全員がログアウトになるため、今までどおり署名で判定する。
 * 店向けの口は false を断る（core/business/business-access.guard.ts）。
 */
function isFromTrustedIssuer(payload: SupabaseJwtPayload): boolean {
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes('authenticated')) return false;
  return (
    issuers.length === 0 ||
    issuers.includes(String(payload.iss ?? '').replace(/\/$/, ''))
  );
}
