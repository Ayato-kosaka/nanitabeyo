import { createHmac, generateKeyPairSync, sign } from 'node:crypto';

const URL = 'https://auth.invalid';
const SECRET = 'shared-secret';
const now = Math.floor(Date.now() / 1000);
const { publicKey, privateKey } = generateKeyPairSync('ec', {
  namedCurve: 'P-256',
});
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'ES256' };

type Signer = (body: string) => Buffer;
const hs256 =
  (secret: string): Signer =>
  (body) =>
    createHmac('sha256', secret).update(body).digest();
const es256: Signer = (body) =>
  sign('sha256', Buffer.from(body), {
    key: privateKey,
    dsaEncoding: 'ieee-p1363',
  });

function token(
  header: Record<string, unknown>,
  signer: Signer,
  exp = now + 600,
) {
  const b64 = (value: unknown) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const body = `${b64(header)}.${b64({ sub: 'user-1', exp })}`;
  return `${body}.${signer(body).toString('base64url')}`;
}

/** 本物の passport-jwt に通す。返り値は通ったときの利用者の ID、断ったら null */
async function login(bearer: string, supabaseUrl: string | undefined) {
  jest.resetModules();
  jest.doMock('../config/env', () => ({
    env: { SUPABASE_JWT_SECRET: SECRET, SUPABASE_URL: supabaseUrl },
  }));
  const { SupabaseJwtStrategy } = await import('./jwt.strategy');
  const strategy = Object.create(new SupabaseJwtStrategy()) as Record<
    string,
    unknown
  > & { authenticate(request: unknown): void };
  return new Promise<string | null>((resolve, reject) => {
    strategy.success = (user: { id: string }) => resolve(user.id);
    strategy.fail = () => resolve(null);
    strategy.error = reject;
    strategy.authenticate({ headers: { authorization: `Bearer ${bearer}` } });
  });
}

describe('ログイン用トークンの検証', () => {
  const originalFetch = global.fetch;
  const fetchMock = jest.fn(() =>
    Promise.resolve({ ok: true, json: () => Promise.resolve({ keys: [jwk] }) }),
  );

  beforeEach(() => {
    fetchMock.mockClear();
    global.fetch = fetchMock as unknown as typeof fetch;
  });
  afterAll(() => {
    global.fetch = originalFetch;
  });

  it('HS256 はこれまでどおり通り、公開鍵を取りに行かない', async () => {
    for (const url of [URL, undefined]) {
      expect(await login(token({ alg: 'HS256' }, hs256(SECRET)), url)).toBe(
        'user-1',
      );
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('ES256 は公開鍵で通る', async () => {
    expect(await login(token({ alg: 'ES256', kid: 'k1' }, es256), URL)).toBe(
      'user-1',
    );
    expect(fetchMock).toHaveBeenCalledWith(
      `${URL}/auth/v1/.well-known/jwks.json`,
      expect.anything(),
    );
  });

  it.each([
    ['鍵の違う HS256', token({ alg: 'HS256' }, hs256('other'))],
    [
      '公開鍵を共有鍵として使った HS256',
      token({ alg: 'HS256', kid: 'k1' }, hs256(JSON.stringify(jwk))),
    ],
    ['知らない kid', token({ alg: 'ES256', kid: 'k9' }, es256)],
    ['署名なし', token({ alg: 'none' }, () => Buffer.alloc(0))],
    ['期限切れ', token({ alg: 'ES256', kid: 'k1' }, es256, now - 1)],
  ])('%s は断る', async (_label, bearer) => {
    expect(await login(bearer, URL)).toBeNull();
  });

  it('SUPABASE_URL が無ければ ES256 は断る', async () => {
    expect(
      await login(token({ alg: 'ES256', kid: 'k1' }, es256), undefined),
    ).toBeNull();
  });
});
