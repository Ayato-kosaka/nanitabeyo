// api/src/core/auth/supabase-keys.ts
//
// ログイン用トークンの署名を確かめる鍵を選ぶ。
//
// 【設計】
// - Supabase の署名の方式は 2 つある。ES256（公開鍵。いまの既定）と HS256（共有鍵。以前からの方式）。
//   切り替えの間は両方が届くので、どちらも受ける。
// - **共有鍵は HS256 と名乗ったトークンにだけ渡す。** ヘッダーの alg を信じて鍵を使い回すと、
//   公開鍵を «共有鍵» として使った偽のトークンが通る。
// - 公開鍵の取得に失敗しても、前に取得した鍵で続ける。Supabase の一時的な不調で全員をログアウトさせない。

import { createPublicKey, KeyObject } from 'node:crypto';

const REFRESH_AFTER_MS = 10 * 60_000;
/** 知らない kid を送りつけられても、この間隔より細かくは取りに行かない */
const RETRY_AFTER_MS = 30_000;
const FETCH_TIMEOUT_MS = 5_000;

type Jwk = { kid?: string; kty?: string; alg?: string; use?: string };
type FetchJson = (url: string) => Promise<unknown>;

const fetchJson: FetchJson = async (url) => {
  const response = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`JWKS_HTTP_${response.status}`);
  return response.json();
};

export class JwksKeyStore {
  private keys = new Map<string, KeyObject>();
  private loadedAt = 0;
  private triedAt = 0;
  private loading: Promise<void> | null = null;

  constructor(
    private readonly url: string,
    private readonly load: FetchJson = fetchJson,
    private readonly now: () => number = Date.now,
  ) {}

  async find(kid: string): Promise<KeyObject | null> {
    const isStale = this.now() - this.loadedAt > REFRESH_AFTER_MS;
    const canTry = this.now() - this.triedAt > RETRY_AFTER_MS;
    if (canTry && (isStale || !this.keys.has(kid))) await this.reload();
    // 起動直後に同時に届いたリクエストは、先に始まった取得を待つ
    else if (this.loading) await this.loading;
    return this.keys.get(kid) ?? null;
  }

  private reload(): Promise<void> {
    this.triedAt = this.now();
    this.loading ??= this.load(this.url)
      .then((body) => {
        const jwks = (body as { keys?: Jwk[] })?.keys;
        if (!Array.isArray(jwks)) return;
        const next = new Map<string, KeyObject>();
        for (const jwk of jwks) {
          if (!jwk.kid || jwk.kty !== 'EC') continue;
          next.set(
            jwk.kid,
            createPublicKey({ key: jwk as never, format: 'jwk' }),
          );
        }
        if (next.size === 0) return;
        this.keys = next;
        this.loadedAt = this.now();
      })
      .catch(() => undefined)
      .finally(() => {
        this.loading = null;
      });
    return this.loading;
  }
}

export type VerificationKey = string | KeyObject;

/** トークンのヘッダーだけを読む。中身（payload）は署名を確かめるまで使わない */
function readHeader(token: string): { alg?: string; kid?: string } | null {
  try {
    const header: unknown = JSON.parse(
      Buffer.from(token.split('.')[0], 'base64url').toString('utf8'),
    );
    return typeof header === 'object' ? header : null;
  } catch {
    return null;
  }
}

export async function findVerificationKey(
  token: string,
  options: { sharedSecret: string | null; jwks: JwksKeyStore | null },
): Promise<VerificationKey | null> {
  const header = readHeader(token);
  if (header?.alg === 'HS256') return options.sharedSecret;
  if (header?.alg === 'ES256' && header.kid && options.jwks) {
    return options.jwks.find(header.kid);
  }
  return null;
}

/** 発行者の一覧。`SUPABASE_JWT_ISSUER` が無ければ `SUPABASE_URL` から作る */
export function resolveIssuers(env: {
  SUPABASE_JWT_ISSUER?: string;
  SUPABASE_URL?: string;
}): string[] {
  const listed = (env.SUPABASE_JWT_ISSUER ?? '')
    .split(',')
    .map((issuer) => issuer.trim().replace(/\/$/, ''))
    .filter(Boolean);
  if (listed.length > 0) return listed;
  return env.SUPABASE_URL
    ? [`${env.SUPABASE_URL.replace(/\/$/, '')}/auth/v1`]
    : [];
}
