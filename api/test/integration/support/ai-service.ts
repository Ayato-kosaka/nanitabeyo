import {
  Client,
  type OAuthClientProvider,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from '@modelcontextprotocol/client';
import type { AiScope } from '@shared/domain/aiAccess';
import type { AiAnswer } from '@shared/contracts/aiAccess';
import {
  SAFE_FETCH_TRANSPORT,
  type SafeFetchTransport,
} from '../../../src/core/safe-fetch/safe-fetch.types';
import { FakeSafeFetchTransport } from '../../../src/core/safe-fetch/testing/fake-safe-fetch.transport';
import type { TestApi } from './api';
import { passSecondFactor, type TestMember } from './store';

/** API が «公開の URL» として名乗る値（support/env.ts の MCP_PUBLIC_URL） */
export const PUBLIC_URL = process.env.MCP_PUBLIC_URL!;
export const BUSINESS_URL = `${PUBLIC_URL}/mcp/business`;

/** 新旧どちらの版の仕様で話すか。AI サービスによって対応している版が違う */
export type Era = 'legacy' | 'modern';
export const ERAS: readonly Era[] = ['legacy', 'modern'];

/** 公開の URL への通信を、試験が待ち受けている URL へ流す。それ以外の相手には出さない */
export const fetchFrom =
  (api: TestApi, ip = '198.51.100.7'): typeof fetch =>
  (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (!url.startsWith(PUBLIC_URL)) throw new Error(`外部への通信: ${url}`);
    const target = api.origin + url.slice(PUBLIC_URL.length);
    const headers = new Headers(
      init?.headers ?? (input instanceof Request ? input.headers : undefined),
    );
    headers.set('x-forwarded-for', ip);
    return fetch(target, { ...init, headers, redirect: 'manual' });
  };

export type ToolResult = {
  isError: boolean;
  text: string;
  data: any;
  code: string | null;
};
export type AiClient = {
  client: Client;
  call: (name: string, args?: object) => Promise<ToolResult>;
  /** 失敗したら、その内容を出して止める */
  ok: (name: string, args?: object) => Promise<ToolResult>;
  close: () => Promise<void>;
};

const newClient = (era: Era) =>
  new Client(
    { name: 'integration-test', version: '1.0.0' },
    { versionNegotiation: { mode: era === 'modern' ? 'auto' : 'legacy' } },
  );

export async function connectAiClient(
  api: TestApi,
  path: '/mcp' | '/mcp/business',
  options: { era?: Era; ip?: string; provider?: OAuthClientProvider } = {},
): Promise<AiClient> {
  const client = newClient(options.era ?? 'modern');
  await client.connect(
    new StreamableHTTPClientTransport(new URL(PUBLIC_URL + path), {
      fetch: fetchFrom(api, options.ip),
      authProvider: options.provider,
    }),
  );
  const call = async (name: string, args: object = {}): Promise<ToolResult> => {
    const result = await client.callTool({
      name,
      arguments: args as Record<string, unknown>,
    });
    const data = result.structuredContent as any;
    return {
      isError: result.isError ?? false,
      text: result.content
        .map((item) => (item.type === 'text' ? item.text : ''))
        .join('\n'),
      data,
      code: data?.error?.code ?? null,
    };
  };
  return {
    client,
    call,
    ok: async (name, args) => {
      const result = await call(name, args);
      if (result.isError) throw new Error(`${name}: ${result.text}`);
      return result;
    },
    close: () => client.close(),
  };
}

type Registration = 'cimd' | 'dcr';
/** AI サービスの側。鍵とコードを自分で保管し、利用者をブラウザへ案内する */
export class TestAiService implements OAuthClientProvider {
  readonly clientMetadataUrl?: string;
  authorizationUrl: URL | null = null;
  private client: any;
  private saved: any;
  private verifier = '';
  private discovered: any;

  constructor(
    registration: Registration,
    readonly redirectUrl = 'https://claude.ai/api/mcp/auth_callback',
    clientMetadataUrl = 'https://claude.ai/oauth/test-client-metadata',
  ) {
    if (registration === 'cimd') this.clientMetadataUrl = clientMetadataUrl;
  }

  get clientMetadata() {
    return {
      client_name: 'AI サービス（試験）',
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }
  state = () => 'state-from-client';
  clientInformation = () => this.client;
  saveClientInformation = (value: any) => void (this.client = value);
  tokens = () => this.saved;
  saveTokens = (value: any) => void (this.saved = value);
  redirectToAuthorization = (url: URL) => void (this.authorizationUrl = url);
  saveCodeVerifier = (value: string) => void (this.verifier = value);
  codeVerifier = () => this.verifier;
  saveDiscoveryState = (value: any) => void (this.discovered = value);
  discoveryState = () => this.discovered;
}

/** 相手のドメインで公開している文書（Client ID Metadata Document）を、外部へ出ずに返す */
export function publishClientMetadata(
  api: TestApi,
  service: TestAiService,
  change: object = {},
): FakeSafeFetchTransport {
  const fake = new FakeSafeFetchTransport();
  const url = service.clientMetadataUrl!;
  fake.route(url, {
    status: 200,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_id: url,
      ...service.clientMetadata,
      ...change,
    }),
  });
  const transport = api.get<SafeFetchTransport>(SAFE_FETCH_TRANSPORT, {
    strict: false,
  });
  transport.lookupAll = fake.lookupAll.bind(fake);
  transport.request = fake.request.bind(fake);
  return fake;
}

/** AI サービスが接続を始め、担当者を案内する URL（同意の画面）を得るところまで */
export async function startConnecting(
  api: TestApi,
  service: TestAiService,
  era: Era = 'modern',
): Promise<{ requestId: string; transport: StreamableHTTPClientTransport }> {
  const transport = new StreamableHTTPClientTransport(new URL(BUSINESS_URL), {
    fetch: fetchFrom(api),
    authProvider: service,
  });
  const refused = await newClient(era)
    .connect(transport)
    .then(
      () => null,
      (error: unknown) => error,
    );
  if (!(refused instanceof UnauthorizedError)) {
    throw refused instanceof Error
      ? refused
      : new Error('ログインなしで接続できた');
  }
  const reply = await fetchFrom(api)(service.authorizationUrl!, {});
  const consent = new URL(reply.headers.get('location') ?? 'about:blank');
  const requestId = consent.searchParams.get('request');
  if (!requestId)
    throw new Error(`同意の画面へ進まない: ${consent.toString()}`);
  return { requestId, transport };
}

/** 接続の開始 → 担当者の同意 → 鍵の受け取りまで */
export async function connectAsMember(
  api: TestApi,
  member: TestMember,
  storeIds: readonly string[],
  options: {
    scopes?: readonly AiScope[];
    era?: Era;
    registration?: Registration;
  } = {},
): Promise<AiClient & { service: TestAiService }> {
  const service = new TestAiService(options.registration ?? 'cimd');
  if (service.clientMetadataUrl) publishClientMetadata(api, service);
  const { requestId, transport } = await startConnecting(
    api,
    service,
    options.era,
  );
  await passSecondFactor(api, member);
  const answer = await member.call<AiAnswer>(
    'post',
    `/v1/business/me/ai-requests/${requestId}/answer`,
    {
      accept: true,
      storeIds,
      scopes: options.scopes ?? ['reservations:read', 'reservations:write'],
    },
  );
  if (answer.status !== 200) throw new Error(`同意: ${answer.code}`);
  await transport.finishAuth(new URL(answer.data.redirectTo).searchParams);
  const connected = await connectAiClient(api, '/mcp/business', {
    era: options.era,
    provider: service,
  });
  return { ...connected, service };
}
