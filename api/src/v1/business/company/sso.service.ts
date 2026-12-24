import { Injectable } from '@nestjs/common';
import type { ssoConnectionInput, SsoStatus } from '@shared/contracts/company';
import type { z } from 'zod';
import {
  AuditService,
  BusinessTransaction,
  conflict,
} from '../../../core/business';

/** お申し込みの問い合わせを見分ける。画面から送られる値ではなく、サーバーが付ける */
export const SSO_REQUEST_SCREEN = 'sso-request';

/**
 * #2194 会社のアカウントでのログイン（SSO）。
 *
 * 【設計】接続の登録は、認証の基盤と相手の会社の設定の両方が要るので、画面からは申し込みを受け、
 * 運営が登録する。ログインした人の会社は、メールのドメインではなく接続の ID で決める
 * （ドメインは後から別の会社の手に渡ることがある）。
 */
@Injectable()
export class SsoService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly audit: AuditService,
  ) {}

  async status(organizationId: string): Promise<SsoStatus> {
    const { db } = this.transaction;
    const [connection, request] = await Promise.all([
      db.sso_connections.findFirst({
        where: { organization_id: organizationId },
        orderBy: { created_at: 'desc' },
      }),
      db.support_threads.findFirst({
        where: {
          organization_id: organizationId,
          screen: SSO_REQUEST_SCREEN,
          status: { not: 'closed' },
        },
        orderBy: { created_at: 'desc' },
        select: { id: true, code: true, created_at: true },
      }),
    ]);
    return {
      connection: connection && {
        domains: connection.domains,
        status: connection.status as NonNullable<
          SsoStatus['connection']
        >['status'],
        trustsIdpMfa: connection.trusts_idp_mfa,
      },
      request: request && {
        threadId: request.id,
        code: request.code,
        requestedAt: request.created_at.toISOString(),
      },
    };
  }

  /** 運営が登録する。同じ接続を 2 つの会社に付けると、片方の社員がもう片方に入れてしまう */
  async save(
    organizationId: string,
    input: z.output<typeof ssoConnectionInput>,
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      const taken = await tx.sso_connections.count({
        where: {
          organization_id: { not: organizationId },
          OR: [
            { provider_id: input.providerId },
            {
              domains: { hasSome: input.domains },
              status: { not: 'disabled' },
            },
          ],
        },
      });
      if (taken > 0) throw conflict('ALREADY_EXISTS');
      const data = {
        domains: input.domains,
        trusts_idp_mfa: input.trustsIdpMfa,
        status: input.status,
        updated_at: new Date(),
      };
      await tx.sso_connections.upsert({
        where: { provider_id: input.providerId },
        create: {
          organization_id: organizationId,
          provider_id: input.providerId,
          ...data,
        },
        update: data,
        select: { id: true },
      });
      await this.audit.record(tx, {
        organizationId,
        action: 'sso.saved',
        targetType: 'organization',
        targetId: organizationId,
        detail: { status: input.status },
      });
    });
  }
}
