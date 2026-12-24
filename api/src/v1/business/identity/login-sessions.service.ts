import { Injectable } from '@nestjs/common';
import type { LoginSession } from '@shared/contracts/identity';
import {
  BusinessContextService,
  BusinessTransaction,
  notFound,
} from '../../../core/business';

type Login = { userId: string; sessionId: string };

/** #2194 自分がいま入っている端末。なくした端末だけを切れるようにする */
@Injectable()
export class LoginSessionsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly context: BusinessContextService,
  ) {}

  async list(login: Login): Promise<LoginSession[]> {
    const rows = await this.transaction.db.member_sessions.findMany({
      where: {
        user_id: login.userId,
        revoked_at: null,
        expires_at: { gt: new Date() },
        // 14 日使わないログインは、行が残っていても通らない（access.repository の LOGIN_IDLE）
        last_seen_at: { gt: new Date(Date.now() - 14 * 86_400_000) },
      },
      orderBy: { last_seen_at: 'desc' },
      take: 50,
    });
    return rows.map((row) => ({
      id: row.auth_session_id,
      startedAt: row.started_at.toISOString(),
      lastSeenAt: row.last_seen_at.toISOString(),
      userAgent: row.user_agent,
      isCurrent: row.auth_session_id === login.sessionId,
    }));
  }

  /** «どの端末か» は、画面を開いたときに 1 回だけ控える（台帳が数秒おきに来るたびには書かない） */
  async remember(login: Login): Promise<void> {
    const origin = this.context.origin();
    const userAgent = origin?.userAgent?.slice(0, 500) ?? null;
    await this.transaction.db.$executeRaw`
      INSERT INTO business.member_sessions AS ms (auth_session_id, user_id, expires_at, user_agent, ip)
      VALUES (${login.sessionId}::uuid, ${login.userId}::uuid, now() + interval '30 days',
        ${userAgent}, ${origin?.ip ?? null}::inet)
      ON CONFLICT (auth_session_id) DO UPDATE SET user_agent = EXCLUDED.user_agent, ip = EXCLUDED.ip
      WHERE ms.revoked_at IS NULL AND ms.user_id = EXCLUDED.user_id AND EXCLUDED.user_agent IS NOT NULL
        AND (ms.user_agent IS DISTINCT FROM EXCLUDED.user_agent OR ms.ip IS DISTINCT FROM EXCLUDED.ip)`;
  }

  async revoke(login: Login, sessionId: string): Promise<void> {
    const { count } = await this.transaction.db.member_sessions.updateMany({
      where: {
        auth_session_id: sessionId,
        user_id: login.userId,
        revoked_at: null,
      },
      data: { revoked_at: new Date(), revoked_reason: 'signed_out_remotely' },
    });
    if (count === 0) throw notFound('NOT_FOUND');
  }

  /** この人の店向けのログインを、いまのものも含めて全部切る。一般向けアプリのログインには触らない */
  async revokeAll(login: Login): Promise<void> {
    await this.transaction.db.member_sessions.updateMany({
      where: { user_id: login.userId, revoked_at: null },
      data: { revoked_at: new Date(), revoked_reason: 'signed_out_everywhere' },
    });
  }
}
