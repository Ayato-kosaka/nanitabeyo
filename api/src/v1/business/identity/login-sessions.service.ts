import { Injectable } from '@nestjs/common';
import type { LoginSession } from '@shared/contracts/identity';
import { deviceLabel } from '@shared/domain/deviceLabel';
import {
  BusinessContextService,
  BusinessTransaction,
  notFound,
  publishAlert,
  type Tx,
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

  /** 「どの端末か」は、画面を開いたときに 1 回だけ控える（台帳が数秒おきに来るたびには書かない） */
  async remember(login: Login): Promise<void> {
    const origin = this.context.origin();
    const userAgent = origin?.userAgent?.slice(0, 500) ?? null;
    await this.transaction.run(async (tx) => {
      // 行は、認証の確認（access.repository の touch）が先に作ることがある。端末の名前が初めて入ったときが「新しいログイン」
      const [previous] = await tx.$queryRaw<{ user_agent: string | null }[]>`
        SELECT ms.user_agent FROM business.member_sessions ms
        WHERE ms.auth_session_id = ${login.sessionId}::uuid AND ms.user_id = ${login.userId}::uuid
        FOR UPDATE`;
      const count = await tx.$executeRaw`
        INSERT INTO business.member_sessions AS ms (auth_session_id, user_id, expires_at, user_agent, ip)
        VALUES (${login.sessionId}::uuid, ${login.userId}::uuid, now() + interval '30 days',
          ${userAgent}, ${origin?.ip ?? null}::inet)
        ON CONFLICT (auth_session_id) DO UPDATE SET user_agent = EXCLUDED.user_agent, ip = EXCLUDED.ip
        WHERE ms.revoked_at IS NULL AND ms.user_id = EXCLUDED.user_id AND EXCLUDED.user_agent IS NOT NULL
          AND (ms.user_agent IS DISTINCT FROM EXCLUDED.user_agent OR ms.ip IS DISTINCT FROM EXCLUDED.ip)`;
      if (count > 0 && userAgent && !previous?.user_agent) {
        await this.warnNewDevice(tx, login, userAgent);
      }
    });
  }

  /**
   * これまでに使ったことの無い種類の端末なら、本人に知らせる。
   *
   * 【設計】比べるのは「iPhone の Safari」までにする。IP やブラウザの版で比べると、
   * 外出のたび・更新のたびに届き、本当の乗っ取りの 1 通も読まれなくなる。
   */
  private async warnNewDevice(
    tx: Tx,
    login: Login,
    userAgent: string,
  ): Promise<void> {
    const device = deviceLabel(userAgent);
    const known = await tx.member_sessions.findMany({
      where: {
        user_id: login.userId,
        auth_session_id: { not: login.sessionId },
        user_agent: { not: null },
      },
      orderBy: { started_at: 'desc' },
      take: 100,
      select: { user_agent: true },
    });
    // 初めてのログインは、本人が登録したばかり
    if (known.length === 0) return;
    if (known.some((row) => deviceLabel(row.user_agent) === device)) return;
    const member = await tx.members.findFirst({
      where: { user_id: login.userId, status: 'active' },
      orderBy: { created_at: 'asc' },
      select: { id: true, organization_id: true },
    });
    if (!member) return;
    await publishAlert(tx, {
      event: 'login.new_device',
      organizationId: member.organization_id,
      memberIds: [member.id],
      params: { device },
      key: login.sessionId,
    });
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
