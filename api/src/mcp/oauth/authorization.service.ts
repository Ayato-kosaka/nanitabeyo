import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { AI_SCOPES, type AiScope, isAiScope } from '@shared/domain/aiAccess';
import { cutText } from '@shared/domain/storableText';
import { BusinessTransaction, type Tx } from '../../core/business';
import { isSameText } from '../../core/business/secrets';
import { AiConnections } from '../connections/ai-connections.service';
import { type AiServiceUrls, aiServiceUrls } from '../mcp.config';
import { consume, findArtifact, issue, removeExpired } from './oauth-artifacts';
import { OAuthClients } from './oauth-clients.service';
import { OAuthError } from './oauth-error';
import { isRegisteredRedirect } from './redirect-uri';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** 同意の画面を開いたまま、ログインと二段階認証を済ませる時間を含む */
const REQUEST_TTL = 30 * MINUTE;
const CODE_TTL = MINUTE;
const ACCESS_TTL = 15 * MINUTE;
const REFRESH_TTL = 30 * DAY;
/** 返事が届かずに送り直された更新を、盗用と区別する時間 */
const REFRESH_GRACE = 30_000;

/** 同意の途中で保持する、AI サービスからの要求 */
export type AuthorizationRequest = {
  clientId: string;
  redirectUri: string;
  state: string | null;
  codeChallenge: string;
  scopes: AiScope[];
};
type Bound = { clientId: string; resource: string };
type Code = Bound & { redirectUri: string; codeChallenge: string };

export type TokenResponse = {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
};

const authorizeSchema = z.object({
  response_type: z.string(),
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code_challenge_method: z.literal('S256'),
  scope: z.string().max(1000).default(''),
  resource: z.string().max(2000).optional(),
});
const text = z.string().min(1).max(2000);
const tokenSchema = z.object({
  grant_type: z.string(),
  client_id: text,
  resource: text.optional(),
});
const codeSchema = z.object({
  code: text,
  redirect_uri: text,
  code_verifier: z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/),
});

/**
 * #2281 AI サービスに、店舗の担当者の代わりに操作する権限を渡す手続き（OAuth 2.1 の認可サーバー）。
 *
 * 【設計】
 * - 本人の確認は、店舗管理画面のログイン（Supabase Auth）と二段階認証をそのまま使う。ここでは確認しない。
 *   Supabase の鍵を AI サービスに渡すと、本人のすべての操作ができてしまうため、別の鍵を発行する。
 * - 鍵は «接続»（business.ai_connections）に結び付き、解除・停止・退職で、次の呼び出しから使えなくなる。
 * - 発行する値は意味を持たない乱数で、DB にはハッシュだけを置く。
 */
@Injectable()
export class AuthorizationService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly clients: OAuthClients,
    private readonly connections: AiConnections,
  ) {}

  /**
   * 接続の開始。次に開く URL を返す。
   * 相手か戻り先が確認できない要求だけは例外にする（確認できていない URL へ転送しない）。
   */
  async begin(query: Record<string, unknown>): Promise<string> {
    const urls = requireUrls();
    const { client_id: clientId, redirect_uri: redirectUri, state } = query;
    if (typeof clientId !== 'string' || typeof redirectUri !== 'string') {
      throw new OAuthError(
        'invalid_request',
        'client_id and redirect_uri are required',
      );
    }
    const client = await this.clients.resolve(clientId);
    if (!isRegisteredRedirect(redirectUri, client.redirect_uris)) {
      throw new OAuthError(
        'invalid_redirect_uri',
        'redirect_uri is not registered for this client',
      );
    }
    const back = {
      redirectUri,
      state: typeof state === 'string' ? cutText(state, 2000) : null,
    };
    const parsed = authorizeSchema.safeParse(query);
    if (query.response_type !== 'code') {
      return returnTo(urls, back, { error: 'unsupported_response_type' });
    }
    if (!parsed.success) {
      return returnTo(urls, back, {
        error: 'invalid_request',
        error_description: 'PKCE with S256 is required',
      });
    }
    const { code_challenge: codeChallenge, scope, resource } = parsed.data;
    if (!isSameResource(resource, urls)) {
      return returnTo(urls, back, { error: 'invalid_target' });
    }
    const asked = scope.split(' ').filter(Boolean);
    const scopes = asked.length ? asked.filter(isAiScope) : [...AI_SCOPES];
    if (scopes.length === 0) {
      return returnTo(urls, back, { error: 'invalid_scope' });
    }
    const requestId = await this.transaction.run(async (tx) => {
      await removeExpired(tx);
      return issue(tx, 'request', {
        payload: { ...back, clientId, codeChallenge, scopes },
        ttlMs: REQUEST_TTL,
      });
    });
    return urls.consentPage(requestId);
  }

  /** 同意の画面から。無い・期限切れ・回答済みなら null */
  async findRequest(
    tx: Tx,
    requestId: string,
  ): Promise<(AuthorizationRequest & { expiresAt: Date }) | null> {
    const found = await findArtifact<AuthorizationRequest>(
      tx,
      'request',
      requestId,
    );
    if (!found || found.consumedAt) return null;
    return { ...found.payload, expiresAt: found.expiresAt };
  }

  /** 回答済みにする。同時に 2 回押されても、通るのは 1 回だけ */
  close = (tx: Tx, requestId: string) => consume(tx, 'request', requestId);

  /** 同意した。AI サービスは、この URL に付いた 1 回限りのコードを鍵に替える */
  async approve(
    tx: Tx,
    request: AuthorizationRequest,
    connectionId: string,
  ): Promise<string> {
    const urls = requireUrls();
    const code = await issue(tx, 'code', {
      grantId: connectionId,
      payload: {
        clientId: request.clientId,
        redirectUri: request.redirectUri,
        codeChallenge: request.codeChallenge,
        resource: urls.resource,
      },
      ttlMs: CODE_TTL,
    });
    return returnTo(urls, request, { code });
  }

  decline = (request: AuthorizationRequest) =>
    returnTo(requireUrls(), request, { error: 'access_denied' });

  /** 鍵の発行と更新（RFC 6749 §3.2） */
  async exchange(body: unknown): Promise<TokenResponse> {
    const common = read(tokenSchema, body);
    const client = await this.clients.findUsable(common.client_id);
    if (!isSameResource(common.resource, requireUrls())) {
      throw new OAuthError('invalid_target', 'unknown resource');
    }
    switch (common.grant_type) {
      case 'authorization_code':
        return this.redeemCode(client.client_id, read(codeSchema, body));
      case 'refresh_token':
        return this.refresh(
          client.client_id,
          read(z.object({ refresh_token: text }), body).refresh_token,
        );
      default:
        throw new OAuthError('unsupported_grant_type', 'unsupported grant');
    }
  }

  /** AI サービスの側で接続をやめた（RFC 7009）。知らない値でも成功として返す */
  async revoke(body: unknown): Promise<void> {
    const input = read(z.object({ token: text, client_id: text }), body);
    await this.transaction.run(async (tx) => {
      const kind = input.token.startsWith('nbf_') ? 'refresh' : 'access';
      const found = await findArtifact<Bound>(tx, kind, input.token);
      if (!found || found.payload.clientId !== input.client_id) return;
      if (kind === 'access') await consume(tx, kind, input.token);
      else {
        await this.connections.end(tx, found.grantId!, 'requested_by_service');
      }
    });
  }

  private async redeemCode(
    clientId: string,
    input: z.output<typeof codeSchema>,
  ): Promise<TokenResponse> {
    const tokens = await this.transaction.run(async (tx) => {
      const found = await findArtifact<Code>(tx, 'code', input.code);
      if (!found || found.payload.clientId !== clientId) return null;
      const { payload } = found;
      if (
        payload.redirectUri !== input.redirect_uri ||
        !isSameText(challengeOf(input.code_verifier), payload.codeChallenge)
      ) {
        return null;
      }
      const connectionId = found.grantId!;
      if (!(await consume(tx, 'code', input.code))) {
        // 1 回限りのコードが 2 回届いた。どちらが本人か分からないため、接続ごと解除する
        await this.connections.end(tx, connectionId, 'token_reused');
        return null;
      }
      const connection = await this.connections.activate(tx, connectionId);
      return connection && this.issueTokens(tx, connection, payload);
    });
    return tokens ?? invalidGrant();
  }

  private async refresh(
    clientId: string,
    token: string,
  ): Promise<TokenResponse> {
    const tokens = await this.transaction.run(async (tx) => {
      const found = await findArtifact<Bound>(tx, 'refresh', token);
      if (!found || found.payload.clientId !== clientId) return null;
      const connectionId = found.grantId!;
      const isFirst = await consume(tx, 'refresh', token);
      const usedAt = found.consumedAt?.getTime() ?? Date.now();
      if (!isFirst && Date.now() - usedAt > REFRESH_GRACE) {
        await this.connections.end(tx, connectionId, 'token_reused');
        return null;
      }
      const connection = await this.connections.findActive(tx, connectionId);
      return connection && this.issueTokens(tx, connection, found.payload);
    });
    return tokens ?? invalidGrant();
  }

  private async issueTokens(
    tx: Tx,
    connection: { id: string; scopes: string[]; expiresAt: Date },
    { clientId, resource }: Bound,
  ): Promise<TokenResponse> {
    const remaining = connection.expiresAt.getTime() - Date.now();
    const common = {
      grantId: connection.id,
      payload: { clientId, resource },
    };
    return {
      access_token: await issue(tx, 'access', {
        ...common,
        ttlMs: Math.min(ACCESS_TTL, remaining),
      }),
      token_type: 'Bearer',
      expires_in: Math.floor(Math.min(ACCESS_TTL, remaining) / 1000),
      refresh_token: await issue(tx, 'refresh', {
        ...common,
        ttlMs: Math.min(REFRESH_TTL, remaining),
      }),
      scope: connection.scopes.join(' '),
    };
  }
}

export function requireUrls(): AiServiceUrls {
  const urls = aiServiceUrls();
  if (!urls) throw new Error('AI_SERVICE_NOT_CONFIGURED');
  return urls;
}

const challengeOf = (verifier: string) =>
  createHash('sha256').update(verifier).digest('base64url');

function invalidGrant(): never {
  throw new OAuthError('invalid_grant', 'the grant is invalid or expired');
}

/** リソースの指定が無ければ、この認可サーバーが守る唯一のリソースとして扱う */
function isSameResource(value: string | undefined, urls: AiServiceUrls) {
  if (value === undefined) return true;
  try {
    return new URL(value).href === new URL(urls.resource).href;
  } catch {
    return false;
  }
}

function read<Output>(
  schema: z.ZodType<Output, z.ZodTypeDef, unknown>,
  body: unknown,
): Output {
  const parsed = schema.safeParse(body);
  if (parsed.success) return parsed.data;
  const fields = parsed.error.issues.map(({ path }) => path.join('.'));
  throw new OAuthError(
    'invalid_request',
    `missing or malformed: ${[...new Set(fields)].join(', ')}`,
  );
}

/** 戻り先に結果を付ける。`iss` は、別の認可サーバーの返事と取り違えさせる攻撃への備え（RFC 9207） */
function returnTo(
  urls: AiServiceUrls,
  { redirectUri, state }: { redirectUri: string; state: string | null },
  result: Record<string, string>,
): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries({
    ...result,
    ...(state === null ? {} : { state }),
    iss: urls.issuer,
  })) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}
