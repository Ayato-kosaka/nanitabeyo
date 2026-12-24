import { createHmac, randomUUID } from 'node:crypto';
import { TEST_JWT_SECRET } from './env';

const encode = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

export type TestUser = {
  userId: string;
  sessionId: string;
  email: string;
  token: string;
};

/** Supabase のログインと同じ形の鍵。`sessionId` が «どのログインか» になる */
export function createTestUser(
  options: {
    userId?: string;
    isAnonymous?: boolean;
    hours?: number;
    claims?: object;
  } = {},
): TestUser {
  const { userId = randomUUID(), isAnonymous = false, hours = 1 } = options;
  const sessionId = randomUUID();
  const email = `${userId.slice(0, 8)}@example.com`;
  const now = Math.floor(Date.now() / 1000);
  const body = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    sub: userId,
    aud: 'authenticated',
    role: 'authenticated',
    session_id: sessionId,
    is_anonymous: isAnonymous,
    email,
    iat: now,
    exp: now + hours * 3600,
    ...options.claims,
  })}`;
  const signature = createHmac('sha256', TEST_JWT_SECRET)
    .update(body)
    .digest('base64url');
  return { userId, sessionId, email, token: `${body}.${signature}` };
}
