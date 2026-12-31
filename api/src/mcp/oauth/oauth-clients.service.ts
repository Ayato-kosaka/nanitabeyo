import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AiClient } from '@shared/contracts/aiAccess';
import { cutText } from '@shared/domain/storableText';
import type { Prisma } from '../../../../shared/prisma/client';
import { BusinessTransaction } from '../../core/business';
import { newSecret } from '../../core/business/secrets';
import { AppLoggerService } from '../../core/logger/logger.service';
import { SafeFetchService } from '../../core/safe-fetch/safe-fetch.service';
import { SafeFetchError } from '../../core/safe-fetch/safe-fetch.types';
import { OAuthError } from './oauth-error';
import { isUsableRedirectUri } from './redirect-uri';

const DAY = 24 * 60 * 60_000;
const MAX_DOCUMENT_BYTES = 64 * 1024;
/** 接続に使われないまま残った «その場の登録» を消すまで */
const UNUSED_REGISTRATION_DAYS = 7;
/** 提供元のドメインを当社が確認しているサービス。同意の画面で «確認済み» と表示する */
const VERIFIED_HOSTS: ReadonlySet<string> = new Set([
  'claude.ai',
  'chatgpt.com',
]);

/** 相手が申告した名称。改行・制御文字・文字の向きを変える文字で、同意の画面の表示を偽れないようにする */
const nameSchema = z
  .string()
  .transform((value) =>
    cutText(
      value
        .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim(),
      80,
    ),
  )
  .pipe(z.string().min(1));
const redirectUrisSchema = z
  .array(z.string().max(2000).refine(isUsableRedirectUri))
  .min(1)
  .max(20);
const documentSchema = z.object({
  client_id: z.string(),
  client_name: nameSchema,
  redirect_uris: redirectUrisSchema,
  // 公開の文書に共有の秘密は書けない。書いてある文書は仕様に反する
  token_endpoint_auth_method: z
    .string()
    .refine((method) => !method.startsWith('client_secret'))
    .optional(),
});
const registrationSchema = z.object({
  client_name: nameSchema.catch('名称の申告なし'),
  redirect_uris: redirectUrisSchema,
});

const SELECT = {
  id: true,
  client_id: true,
  registration: true,
  display_name: true,
  redirect_uris: true,
  metadata: true,
  is_verified: true,
  blocked_at: true,
} satisfies Prisma.oauth_clientsSelect;
export type OAuthClient = Prisma.oauth_clientsGetPayload<{
  select: typeof SELECT;
}>;

/**
 * #2281 接続を求めてくる AI サービスの登録。
 *
 * 【設計】相手の識別は 2 通り。
 * - 相手が自分のドメインで公開している文書の URL を、そのまま ID として使う（Client ID Metadata Documents）。
 *   事前の登録が要らず、ドメインで提供元が分かるため、こちらを優先する。
 * - その場で登録する（RFC 7591）。上の方法に対応していない AI サービスのため。名称は自己申告でしかない。
 */
@Injectable()
export class OAuthClients {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly safeFetch: SafeFetchService,
    private readonly logger: AppLoggerService,
  ) {}

  /** 接続の開始。公開の文書は 1 日ごとに読み直す（戻り先を差し替えた・提供をやめたことに気づけるように） */
  async resolve(clientId: string): Promise<OAuthClient> {
    const known = await this.find(clientId);
    if (known?.blocked_at) throw unknownClient();
    if (!isDocumentUrl(clientId)) {
      if (!known) throw unknownClient();
      return known;
    }
    const { fetchedAt } = (known?.metadata ?? {}) as { fetchedAt?: string };
    if (known && Date.now() - Date.parse(fetchedAt ?? '') < DAY) return known;
    return this.readDocument(clientId);
  }

  /** 登録済みのものだけ（トークンの発行・更新）。外部へは読みに行かない */
  async findUsable(clientId: string): Promise<OAuthClient> {
    const client = await this.find(clientId);
    if (!client || client.blocked_at) throw unknownClient();
    return client;
  }

  /** その場での登録（RFC 7591） */
  async register(body: unknown): Promise<OAuthClient> {
    const parsed = registrationSchema.safeParse(body);
    if (!parsed.success) {
      const isRedirect = parsed.error.issues.some(
        ({ path }) => path[0] === 'redirect_uris',
      );
      throw isRedirect
        ? new OAuthError(
            'invalid_redirect_uri',
            'redirect_uris must be https or loopback URLs without a fragment',
          )
        : new OAuthError('invalid_client_metadata', 'invalid client metadata');
    }
    const { db } = this.transaction;
    await db.oauth_clients.deleteMany({
      where: {
        registration: 'dcr',
        created_at: {
          lt: new Date(Date.now() - UNUSED_REGISTRATION_DAYS * DAY),
        },
        ai_connections: { none: {} },
        blocked_at: null,
      },
    });
    return db.oauth_clients.create({
      data: {
        client_id: newSecret('nbo_'),
        registration: 'dcr',
        display_name: parsed.data.client_name,
        redirect_uris: parsed.data.redirect_uris,
      },
      select: SELECT,
    });
  }

  private find(clientId: string): Promise<OAuthClient | null> {
    return this.transaction.db.oauth_clients.findUnique({
      where: { client_id: clientId },
      select: SELECT,
    });
  }

  private async readDocument(clientId: string): Promise<OAuthClient> {
    const document = await this.safeFetch
      .fetchUntrustedJson(clientId, {
        apiName: 'OAuth client metadata',
        functionName: 'OAuthClients.readDocument',
        maxResponseBytes: MAX_DOCUMENT_BYTES,
      })
      .catch((error: unknown) => {
        if (!(error instanceof SafeFetchError)) throw error;
        this.logger.warn('AiClientMetadataUnavailable', 'OAuthClients', {
          kind: error.kind,
          host: new URL(clientId).hostname,
        });
        throw new OAuthError(
          'invalid_client',
          'the client metadata document could not be retrieved',
        );
      });
    const parsed = documentSchema.safeParse(document);
    // 文書の中の ID と URL が違えば、別の相手の文書を借りている
    if (!parsed.success || parsed.data.client_id !== clientId) {
      throw new OAuthError(
        'invalid_client',
        'the client metadata document is not valid',
      );
    }
    const values = {
      display_name: parsed.data.client_name,
      redirect_uris: parsed.data.redirect_uris,
      metadata: { fetchedAt: new Date().toISOString() },
      is_verified: VERIFIED_HOSTS.has(new URL(clientId).hostname),
    };
    return this.transaction.db.oauth_clients.upsert({
      where: { client_id: clientId },
      create: { client_id: clientId, registration: 'cimd', ...values },
      update: values,
      select: SELECT,
    });
  }
}

const unknownClient = () =>
  new OAuthError('invalid_client', 'the client is not registered');

/** 文書の URL を ID として使う形。経路の無い URL はドメイン全体の識別になってしまうため認めない */
function isDocumentUrl(clientId: string): boolean {
  if (!clientId.startsWith('https://') || clientId.length > 2000) return false;
  try {
    const url = new URL(clientId);
    // 別の書き方で同じ文書を指す ID（`/a/../b`）を、別の相手として登録させない
    return url.href === clientId && url.pathname !== '/' && url.hash === '';
  } catch {
    return false;
  }
}

export const toAiClient = (
  client: Pick<
    OAuthClient,
    'client_id' | 'registration' | 'display_name' | 'is_verified'
  >,
): AiClient => ({
  name: client.display_name,
  host:
    client.registration === 'cimd' ? new URL(client.client_id).hostname : null,
  isVerified: client.is_verified,
});
