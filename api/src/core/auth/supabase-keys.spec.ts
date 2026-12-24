import { createHmac, generateKeyPairSync, sign } from 'node:crypto';
import {
  findVerificationKey,
  JwksKeyStore,
  resolveIssuers,
} from './supabase-keys';

const b64 = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');
const token = (header: Record<string, unknown>) => {
  const body = `${b64(header)}.${b64({ sub: 'u' })}`;
  return `${body}.${createHmac('sha256', 's').update(body).digest('base64url')}`;
};

function newKey(kid: string) {
  const { publicKey, privateKey } = generateKeyPairSync('ec', {
    namedCurve: 'P-256',
  });
  return {
    privateKey,
    jwk: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'ES256' },
  };
}

describe('#2194 ログイン用トークンの鍵の選び方', () => {
  const first = newKey('k1');
  let clock: number;
  let load: jest.Mock;
  let jwks: JwksKeyStore;

  beforeEach(() => {
    clock = 1_000_000;
    load = jest.fn().mockResolvedValue({ keys: [first.jwk] });
    jwks = new JwksKeyStore('https://auth.invalid/jwks', load, () => clock);
  });

  const find = (header: Record<string, unknown>) =>
    findVerificationKey(token(header), { sharedSecret: 'shared', jwks });

  it('共有鍵は HS256 と名乗ったトークンにだけ渡す', async () => {
    expect(await find({ alg: 'HS256' })).toBe('shared');
    expect(await find({ alg: 'none' })).toBeNull();
    expect(await find({ alg: 'RS256', kid: 'k1' })).toBeNull();
    // 公開鍵を «共有鍵» に見せかけた HS256 でも、渡るのは共有鍵なので署名が合わない
    expect(await find({ alg: 'HS256', kid: 'k1' })).toBe('shared');
  });

  it('ES256 は kid の公開鍵で確かめられる', async () => {
    const key = await find({ alg: 'ES256', kid: 'k1' });
    const data = Buffer.from('payload');
    const signature = sign('sha256', data, first.privateKey);
    expect(
      typeof key === 'object' &&
        (await import('node:crypto')).verify('sha256', data, key!, signature),
    ).toBe(true);
  });

  it('知らない kid を連打されても、取りに行くのは 30 秒に 1 回', async () => {
    for (let i = 0; i < 50; i++) {
      expect(await find({ alg: 'ES256', kid: `x${i}` })).toBeNull();
    }
    expect(load).toHaveBeenCalledTimes(1);
    clock += 31_000;
    await find({ alg: 'ES256', kid: 'x' });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('鍵の入れ替えのあと、新しい kid を取りに行く', async () => {
    await find({ alg: 'ES256', kid: 'k1' });
    const second = newKey('k2');
    load.mockResolvedValue({ keys: [first.jwk, second.jwk] });
    clock += 31_000;
    expect(await find({ alg: 'ES256', kid: 'k2' })).not.toBeNull();
  });

  it('取得に失敗している間は、手元の控えで続ける', async () => {
    await find({ alg: 'ES256', kid: 'k1' });
    load.mockRejectedValue(new Error('down'));
    clock += 60 * 60_000;
    expect(await find({ alg: 'ES256', kid: 'k1' })).not.toBeNull();
  });

  it('同時に届いた最初のリクエストは、1 回の取得を分け合う', async () => {
    const keys = await Promise.all(
      Array.from({ length: 20 }, () => find({ alg: 'ES256', kid: 'k1' })),
    );
    expect(keys.every(Boolean)).toBe(true);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('発行者は明示があればそれを、無ければ SUPABASE_URL から', () => {
    expect(resolveIssuers({})).toEqual([]);
    expect(resolveIssuers({ SUPABASE_URL: 'https://x.invalid/' })).toEqual([
      'https://x.invalid/auth/v1',
    ]);
    expect(
      resolveIssuers({
        SUPABASE_URL: 'https://x.invalid',
        SUPABASE_JWT_ISSUER: 'https://a.invalid/auth/v1, https://b.invalid/',
      }),
    ).toEqual(['https://a.invalid/auth/v1', 'https://b.invalid']);
  });
});
