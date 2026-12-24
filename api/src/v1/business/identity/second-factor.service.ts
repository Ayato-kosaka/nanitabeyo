import { Injectable } from '@nestjs/common';
import type {
  RecoveryCodes,
  SecondFactorEnrollment,
  SecondFactorStatus,
} from '@shared/contracts/identity';
import {
  badRequest,
  BusinessTransaction,
  conflict,
  forbidden,
  tooManyRequests,
  type Tx,
} from '../../../core/business';
import type { BusinessRequest } from '../../../core/business/access.rule';
import {
  hashRecoveryCode,
  newHumanCode,
  normalizeHumanCode,
  openSecret,
  sealSecret,
  SECRET_VERSION,
} from '../../../core/business/secrets';
import { findTotpStep, newTotpSecret, toBase32, totpUri } from './totp';

type Login = NonNullable<NonNullable<BusinessRequest['business']>['login']>;

const MAX_FAILURES = 5;
const RECOVERY_CODES = 10;

/**
 * #2194 二段階の確認（認証アプリの 6 桁と、復旧コード）。
 *
 * 【設計】数えるのは **照合の前**。照合してから失敗を足すと、同時に何本も投げれば上限を超えて試せる。
 */
@Injectable()
export class SecondFactorService {
  constructor(private readonly transaction: BusinessTransaction) {}

  /** 登録を始める。6 桁が 1 度通るまでは、二段階として数えない */
  async begin(login: Login): Promise<SecondFactorEnrollment> {
    // 登録済みの人の付け替えは、いまの二段階を通してから（盗んだログインで差し替えさせない）
    if (login.state.isEnrolled) this.assertFresh(login);
    const secret = newTotpSecret();
    await this.transaction.run(async (tx) => {
      await tx.second_factors.deleteMany({
        where: { user_id: login.userId, verified_at: null },
      });
      await tx.second_factors.create({
        data: {
          user_id: login.userId,
          name: '認証アプリ',
          secret_enc: new Uint8Array(sealSecret(login.userId, secret)),
          key_version: SECRET_VERSION,
        },
        select: { id: true },
      });
    });
    return {
      uri: totpUri(secret, login.email ?? login.userId),
      secret: toBase32(secret),
    };
  }

  /** 登録の仕上げ。前の登録と復旧コードは、ここで新しいものに置き換わる */
  async confirm(login: Login, code: string): Promise<RecoveryCodes> {
    if (login.state.isEnrolled) this.assertFresh(login);
    const id = await this.consume(login, code, false);
    return this.transaction.run(async (tx) => {
      await tx.second_factors.update({
        where: { id },
        data: { verified_at: new Date() },
        select: { id: true },
      });
      await tx.second_factors.deleteMany({
        where: { user_id: login.userId, id: { not: id } },
      });
      await this.markVerified(tx, login, 'totp');
      return this.issueRecoveryCodes(tx, login.userId);
    });
  }

  async status(login: Login): Promise<SecondFactorStatus> {
    const { db } = this.transaction;
    const [factor, recoveryCodesLeft] = await Promise.all([
      db.second_factors.findFirst({
        where: { user_id: login.userId, verified_at: { not: null } },
        select: { verified_at: true },
      }),
      db.recovery_codes.count({
        where: { user_id: login.userId, used_at: null },
      }),
    ]);
    return {
      isEnrolled: factor !== null,
      enrolledAt: factor?.verified_at?.toISOString() ?? null,
      recoveryCodesLeft,
    };
  }

  async renewRecoveryCodes(login: Login): Promise<RecoveryCodes> {
    if (!login.state.isEnrolled) throw conflict('SECOND_FACTOR_SETUP_REQUIRED');
    this.assertFresh(login);
    return this.transaction.run((tx) =>
      this.issueRecoveryCodes(tx, login.userId),
    );
  }

  private async issueRecoveryCodes(
    tx: Tx,
    userId: string,
  ): Promise<RecoveryCodes> {
    const codes = Array.from({ length: RECOVERY_CODES }, () =>
      newHumanCode(10),
    );
    await tx.recovery_codes.deleteMany({ where: { user_id: userId } });
    await tx.recovery_codes.createMany({
      data: codes.map((value) => ({
        user_id: userId,
        code_hash: hashRecoveryCode(userId, value),
      })),
    });
    return {
      recoveryCodes: codes.map(
        (value) => `${value.slice(0, 5)}-${value.slice(5)}`,
      ),
    };
  }

  async verify(login: Login, code: string): Promise<void> {
    await this.consume(login, code, true);
    await this.transaction.run((tx) => this.markVerified(tx, login, 'totp'));
  }

  /** 認証アプリの入った端末を失くしたとき。1 つのコードは 1 回だけ */
  async recover(login: Login, code: string): Promise<void> {
    const id = await this.countAttempt(login.userId, true);
    await this.transaction.run(async (tx) => {
      const { count } = await tx.recovery_codes.updateMany({
        where: {
          user_id: login.userId,
          code_hash: hashRecoveryCode(login.userId, normalizeHumanCode(code)),
          used_at: null,
        },
        data: { used_at: new Date() },
      });
      if (count === 0) throw badRequest('SECOND_FACTOR_CODE_INVALID');
      await this.clearFailures(tx, id);
      await this.markVerified(tx, login, 'recovery_code');
    });
  }

  private assertFresh(login: Login): void {
    if (
      login.state.verifiedAt === null ||
      Date.now() - login.state.verifiedAt > 10 * 60_000
    ) {
      throw forbidden('SECOND_FACTOR_REQUIRED');
    }
  }

  /** 6 桁を照合し、合った回を «使用済み» にする。通った登録の ID を返す */
  private async consume(
    login: Login,
    code: string,
    isVerified: boolean,
  ): Promise<string> {
    const id = await this.countAttempt(login.userId, isVerified);
    return this.transaction.run(async (tx) => {
      const factor = await tx.second_factors.findUniqueOrThrow({
        where: { id },
        select: { secret_enc: true, last_used_step: true },
      });
      const step = findTotpStep(
        openSecret(login.userId, factor.secret_enc),
        code,
        Date.now(),
        factor.last_used_step === null ? null : Number(factor.last_used_step),
      );
      if (step === null) throw badRequest('SECOND_FACTOR_CODE_INVALID');
      // 同じ 6 桁が同時に 2 本来ても、通るのは 1 本
      const { count } = await tx.second_factors.updateMany({
        where: {
          id,
          OR: [{ last_used_step: null }, { last_used_step: { lt: step } }],
        },
        data: { last_used_step: step, failed_count: 0, locked_until: null },
      });
      if (count === 0) throw badRequest('SECOND_FACTOR_CODE_INVALID');
      return id;
    });
  }

  /** 照合の前に 1 回ぶん数える。5 回続けて違えば 15 分止める */
  private async countAttempt(
    userId: string,
    isVerified: boolean,
  ): Promise<string> {
    const [counted] = await this.transaction.db.$queryRaw<{ id: string }[]>`
      UPDATE business.second_factors SET
        failed_count = CASE WHEN locked_until IS NULL THEN failed_count + 1 ELSE 1 END,
        locked_until = CASE WHEN locked_until IS NULL AND failed_count + 1 >= ${MAX_FAILURES}
          THEN now() + interval '15 minutes' END
      WHERE user_id = ${userId}::uuid AND (verified_at IS NOT NULL) = ${isVerified}
        AND (locked_until IS NULL OR locked_until <= now())
      RETURNING id`;
    if (counted) return counted.id;
    const factor = await this.transaction.db.second_factors.findFirst({
      where: {
        user_id: userId,
        verified_at: isVerified ? { not: null } : null,
      },
      select: { locked_until: true },
    });
    if (!factor) throw conflict('SECOND_FACTOR_SETUP_REQUIRED');
    throw tooManyRequests('TOO_MANY_ATTEMPTS', 'locked', {
      retryAfterSeconds: retryAfter(factor.locked_until),
    });
  }

  private async clearFailures(tx: Tx, id: string): Promise<void> {
    await tx.second_factors.update({
      where: { id },
      data: { failed_count: 0, locked_until: null },
      select: { id: true },
    });
  }

  private async markVerified(
    tx: Tx,
    login: Login,
    method: 'totp' | 'recovery_code',
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO business.member_sessions (auth_session_id, user_id, second_factor_at, second_factor, expires_at)
      VALUES (${login.sessionId}::uuid, ${login.userId}::uuid, now(), ${method}, now() + interval '30 days')
      ON CONFLICT (auth_session_id) DO UPDATE SET second_factor_at = now(), second_factor = ${method}`;
  }
}

export const retryAfter = (until: Date | null) =>
  Math.max(1, Math.ceil(((until?.getTime() ?? 0) - Date.now()) / 1000));
