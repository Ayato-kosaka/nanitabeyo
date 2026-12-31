import { createHash, randomBytes } from 'node:crypto';
import type { AiAccessRequest, AiAnswer } from '@shared/contracts/aiAccess';
import {
  BUSINESS_URL,
  connectAsMember,
  fetchFrom,
  PUBLIC_URL,
  publishClientMetadata,
  TestAiService,
} from './support/ai-service';
import { startTestApi, type TestApi } from './support/api';
import {
  createTestStore,
  passSecondFactor,
  type TestStore,
} from './support/store';

/** #2281 AI サービスの接続の認可（MCP の認可の仕様・OAuth 2.1）。断る条件を 1 つずつ確かめる */
let api: TestApi;
let store: TestStore;
beforeAll(async () => {
  api = await startTestApi();
  store = await createTestStore(api);
});
afterAll(() => api?.close());

const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
const get = (path: string, headers: Record<string, string> = {}) =>
  fetchFrom(api)(PUBLIC_URL + path, { headers });
const post = (path: string, body: Record<string, string>) =>
  fetchFrom(api)(PUBLIC_URL + path, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body).toString(),
  });
const register = async (
  redirectUris = [REDIRECT],
  name = '試験用\u202eサービス',
) => {
  const reply = await fetchFrom(api)(`${PUBLIC_URL}/oauth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_name: name,
      redirect_uris: redirectUris,
    }),
  });
  return { status: reply.status, body: await reply.json() };
};
const authorizeQuery = (clientId: string, change: object = {}) =>
  new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    scope: 'reservations:read reservations:write',
    state: 'abc',
    resource: BUSINESS_URL,
    ...change,
  }).toString();
const authorize = async (clientId: string, change: object = {}) => {
  const reply = await get(
    `/oauth/authorize?${authorizeQuery(clientId, change)}`,
  );
  const location = reply.headers.get('location');
  if (!location && reply.status !== 400)
    throw new Error(`${reply.status} ${await reply.text()}`);
  return { status: reply.status, url: location ? new URL(location) : null };
};
const answer = (requestId: string, body: object, who = store.manager) =>
  who.call<AiAnswer>(
    'post',
    `/v1/business/me/ai-requests/${requestId}/answer`,
    body,
  );
const accept = () => ({
  accept: true,
  storeIds: [store.storeId],
  scopes: ['reservations:read'],
});
/** 同意まで済ませて、1 回限りのコードを得る */
const obtainCode = async () => {
  const { body } = await register();
  const { url } = await authorize(body.client_id);
  await passSecondFactor(api, store.manager);
  const reply = await answer(url!.searchParams.get('request')!, accept());
  const back = new URL(reply.data.redirectTo);
  return {
    clientId: body.client_id as string,
    back,
    grant: {
      grant_type: 'authorization_code',
      client_id: body.client_id as string,
      code: back.searchParams.get('code')!,
      redirect_uri: REDIRECT,
      code_verifier: verifier,
      resource: BUSINESS_URL,
    },
  };
};

it('ログインなしの要求に、認可の情報の場所を知らせる', async () => {
  const refused = await fetchFrom(api)(BUSINESS_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  expect(refused.status).toBe(401);
  const metadata = `${PUBLIC_URL}/.well-known/oauth-protected-resource/mcp/business`;
  const header = refused.headers.get('www-authenticate')!;
  expect(header).toContain(`resource_metadata="${metadata}"`);
  expect(header).not.toContain('scope=');

  const resource = await (await get(new URL(metadata).pathname)).json();
  expect(resource).toMatchObject({
    resource: BUSINESS_URL,
    authorization_servers: [PUBLIC_URL],
    scopes_supported: [
      'reservations:read',
      'reservations:write',
      'guests:contact',
    ],
  });
  const server = await (
    await get('/.well-known/oauth-authorization-server')
  ).json();
  expect(server).toMatchObject({
    issuer: PUBLIC_URL,
    code_challenge_methods_supported: ['S256'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  });
});

describe('接続の開始', () => {
  it('戻り先が登録と違う・相手が不明なら、転送せずに止める', async () => {
    const { body } = await register();
    for (const [clientId, change] of [
      [body.client_id, { redirect_uri: `${REDIRECT}/x` }],
      [body.client_id, { redirect_uri: 'https://evil.example/' }],
      ['nbo_unknown', {}],
    ] as const) {
      const reply = await authorize(clientId, change);
      expect(reply).toEqual({ status: 400, url: null });
    }
  });

  it.each([
    ['PKCE が無い', { code_challenge: '' }, 'invalid_request'],
    [
      'PKCE が S256 でない',
      { code_challenge_method: 'plain' },
      'invalid_request',
    ],
    ['対象が違う', { resource: 'https://other.example/mcp' }, 'invalid_target'],
    ['範囲が不明', { scope: 'settings:write' }, 'invalid_scope'],
    ['方式が違う', { response_type: 'token' }, 'unsupported_response_type'],
  ])(
    '%s なら、理由を付けて AI サービスへ戻す',
    async (_name, change, error) => {
      const { body } = await register();
      const { url } = await authorize(body.client_id, change);
      expect(url!.origin + url!.pathname).toBe(REDIRECT);
      expect(Object.fromEntries(url!.searchParams)).toMatchObject({
        error,
        state: 'abc',
        iss: PUBLIC_URL,
      });
    },
  );

  it('その場の登録では、https と端末の中のプログラムだけを戻り先として認める', async () => {
    expect((await register()).body.client_name).toBe('試験用 サービス');
    // 保存できない文字も、断らずに空白にする
    const { body } = await register([REDIRECT], `試験\0用${'あ'.repeat(76)}👶`);
    expect(body.client_name).toBe(`試験 用${'あ'.repeat(76)}`);
    expect((await register(['http://localhost:1234/cb'])).status).toBe(201);
    for (const uri of [
      'http://evil.example/cb',
      'javascript:alert(1)',
      'https://a.example/#x',
      'https://a.example/\0',
    ]) {
      const refused = await register([uri]);
      expect(refused).toMatchObject({
        status: 400,
        body: { error: 'invalid_redirect_uri' },
      });
    }
  });

  it('公開の文書の中の ID が URL と違えば、相手として認めない', async () => {
    const service = new TestAiService(
      'cimd',
      REDIRECT,
      'https://service.example/client.json',
    );
    publishClientMetadata(api, service, {
      client_id: 'https://claude.ai/oauth/other',
    });
    const reply = await authorize(service.clientMetadataUrl!);
    expect(reply).toEqual({ status: 400, url: null });
  });
});

describe('担当者の同意', () => {
  const begin = async () => {
    const { body } = await register();
    const { url } = await authorize(body.client_id);
    expect(url!.pathname).toBe('/app/ai-connect');
    return url!.searchParams.get('request')!;
  };

  it('相手の名称と戻り先、接続できる店舗だけを示す', async () => {
    const requestId = await begin();
    const path = `/v1/business/me/ai-requests/${requestId}`;
    const { data } = await store.manager.call<AiAccessRequest>('get', path);
    expect(data).toMatchObject({
      client: { name: '試験用 サービス', host: null, isVerified: false },
      redirectHost: 'chatgpt.com',
      isLocalRedirect: false,
      requestedScopes: ['reservations:read', 'reservations:write'],
      stores: [{ id: store.storeId, name: 'テスト食堂' }],
    });
    // 接続する権限が無い担当者には、選べる店舗が無い
    const staff = await store.staff.call<AiAccessRequest>('get', path);
    expect(staff.data.stores).toEqual([]);
    expect((await api.caller()('get', path)).status).toBe(401);
  });

  it('二段階認証・権限・要求された範囲のどれが欠けても、接続を作らない', async () => {
    const requestId = await begin();
    const other = await createTestStore(api);
    expect((await answer(requestId, accept(), other.manager)).status).toBe(404);
    expect((await answer(requestId, accept(), store.staff)).status).toBe(403);
    await api.db.member_sessions.deleteMany({
      where: { user_id: store.manager.userId },
    });
    expect((await answer(requestId, accept())).code).toMatch(/^SECOND_FACTOR/);
    await passSecondFactor(api, store.manager);
    const wider = { ...accept(), scopes: ['guests:contact'] };
    expect((await answer(requestId, wider)).status).toBe(400);
    expect(
      await api.db.ai_connections.count({
        where: { organization_id: store.organizationId },
      }),
    ).toBe(0);
  });

  it('許可しなければ、AI サービスへ断りを返し、同じ要求は使えなくなる', async () => {
    const requestId = await begin();
    const { data } = await answer(requestId, { accept: false });
    expect(new URL(data.redirectTo).searchParams.get('error')).toBe(
      'access_denied',
    );
    await passSecondFactor(api, store.manager);
    expect((await answer(requestId, accept())).code).toBe(
      'AI_REQUEST_NOT_FOUND',
    );
  });
});

describe('鍵の発行と更新', () => {
  const errorOf = async (body: Record<string, string>) => {
    const reply = await post('/oauth/token', body);
    return (await reply.json()).error as string | undefined;
  };

  it('PKCE・戻り先・相手・対象が一致したときだけ発行する', async () => {
    const { grant, back } = await obtainCode();
    expect(back.searchParams.get('iss')).toBe(PUBLIC_URL);
    const another = (await register()).body.client_id as string;
    expect(await errorOf({ ...grant, code_verifier: 'x'.repeat(43) })).toBe(
      'invalid_grant',
    );
    expect(await errorOf({ ...grant, redirect_uri: 'https://x.example' })).toBe(
      'invalid_grant',
    );
    expect(await errorOf({ ...grant, client_id: another })).toBe(
      'invalid_grant',
    );
    expect(await errorOf({ ...grant, resource: PUBLIC_URL })).toBe(
      'invalid_target',
    );
    const reply = await post('/oauth/token', grant);
    expect(reply.status).toBe(200);
    expect(reply.headers.get('cache-control')).toBe('no-store');
    expect(await reply.json()).toMatchObject({
      token_type: 'Bearer',
      expires_in: 900,
      scope: 'reservations:read',
    });
  });

  it('1 回限りのコードが 2 回届いたら、接続ごと解除する', async () => {
    const { grant } = await obtainCode();
    const first = await (await post('/oauth/token', grant)).json();
    expect(await errorOf(grant)).toBe('invalid_grant');
    expect(
      await errorOf({
        grant_type: 'refresh_token',
        client_id: grant.client_id,
        refresh_token: first.refresh_token,
      }),
    ).toBe('invalid_grant');
  });

  it('更新のたびに鍵を入れ替え、古い鍵の再使用を検知したら接続を解除する', async () => {
    const { grant } = await obtainCode();
    const first = await (await post('/oauth/token', grant)).json();
    const refresh = (token: string) => ({
      grant_type: 'refresh_token',
      client_id: grant.client_id,
      refresh_token: token,
    });
    const second = await (
      await post('/oauth/token', refresh(first.refresh_token))
    ).json();
    expect(second.refresh_token).not.toBe(first.refresh_token);
    // 返事が届かずに送り直された更新は、短い間だけ受け付ける
    expect(await errorOf(refresh(first.refresh_token))).toBeUndefined();
    await api.db.oauth_artifacts.updateMany({
      where: { kind: 'refresh', consumed_at: { not: null } },
      data: { consumed_at: new Date(Date.now() - 60_000) },
    });
    expect(await errorOf(refresh(first.refresh_token))).toBe('invalid_grant');
    expect(await errorOf(refresh(second.refresh_token))).toBe('invalid_grant');
  });

  it('発行した鍵・コードを、そのままの値で保存しない', async () => {
    const { grant } = await obtainCode();
    const tokens = await (await post('/oauth/token', grant)).json();
    const saved = JSON.stringify(await api.db.oauth_artifacts.findMany());
    for (const value of [
      grant.code,
      tokens.access_token,
      tokens.refresh_token,
    ]) {
      expect(saved).not.toContain(value);
    }
  });
});

it('公開の文書・その場の登録のどちらでも、SDK のクライアントで接続できる', async () => {
  for (const registration of ['cimd', 'dcr'] as const) {
    const ai = await connectAsMember(api, store.manager, [store.storeId], {
      registration,
    });
    await ai.ok('list_stores');
    await ai.close();
  }
  const saved = await api.db.oauth_clients.findFirstOrThrow({
    where: { registration: 'cimd', display_name: 'AI サービス（試験）' },
  });
  expect(saved.is_verified).toBe(true);
});
