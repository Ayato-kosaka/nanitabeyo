import { Injectable } from '@nestjs/common';
import {
  type AuthInfo,
  OAuthError,
  OAuthErrorCode,
  type OAuthTokenVerifier,
} from '@modelcontextprotocol/server';
import { BusinessTransaction } from '../../core/business';
import { AiConnections } from '../connections/ai-connections.service';
import { findArtifact } from '../oauth/oauth-artifacts';

/**
 * #2281 AI サービスが提示した鍵の確認。
 *
 * 【設計】鍵の控えを持たず、呼び出しのたびに DB を読む。接続の解除・担当者の停止を、次の呼び出しから反映するため。
 * 範囲（scopes）は鍵ではなく接続から読む。
 */
@Injectable()
export class AccessTokens implements OAuthTokenVerifier {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly connections: AiConnections,
  ) {}

  async verifyAccessToken(token: string): Promise<AuthInfo> {
    const { db } = this.transaction;
    const found = await findArtifact<{ clientId: string; resource: string }>(
      db,
      'access',
      token,
    );
    const connection =
      found?.grantId && !found.consumedAt
        ? await this.connections.findActive(db, found.grantId)
        : null;
    if (!found || !connection) {
      throw new OAuthError(
        OAuthErrorCode.InvalidToken,
        'the access token is invalid or expired',
      );
    }
    return {
      token,
      clientId: found.payload.clientId,
      scopes: connection.scopes,
      expiresAt: Math.floor(found.expiresAt.getTime() / 1000),
      resource: new URL(found.payload.resource),
      extra: { connectionId: connection.id },
    };
  }
}
