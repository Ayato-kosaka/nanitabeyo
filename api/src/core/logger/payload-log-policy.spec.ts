import {
  describeErrorForLog,
  NOT_LOGGED,
  payloadForLog,
} from './payload-log-policy';

describe('#2194 ログに残すもの', () => {
  it('一般向けの口は今までどおり本文を残し、秘密のキーだけ伏せる', () => {
    expect(payloadForLog('/v1/dish-media?q=1', { a: 1, token: 'x' })).toEqual({
      url: '/v1/dish-media?q=1',
      payload: { a: 1, token: '***' },
    });
    expect(payloadForLog('/v1/restaurants/abc', { a: 1 }).payload).toEqual({
      a: 1,
    });
  });

  it.each([
    '/v1/business/stores/x/guests?q=090',
    '/v1/partner/tickets',
    '/v1/admin/change-requests/x/decision',
    '/v1/booking/x',
    '/v1/restaurants/x/booking',
    '/v1/dish-reviews/x/comments?cursor=1',
    '/v1/dish-reviews/x/comments/y',
    '/v1/restaurants/x/replies',
    '/v1/content-reports',
    '/v1/restaurant-reports',
    '/v1/restaurants/x/post-campaign',
    '/v1/post-campaigns',
    '/v1/users/me/rewards',
    '/v1/users/me/reward-account',
    '/v1/restaurants/x/booking/holds?name=a',
    '/v1/webhooks/x',
    '/internal/booking/outbox/drain',
    '/mcp',
    '/mcp/business',
    '/oauth/authorize?code_challenge=a',
  ])('%s は本文もクエリも出さない', (url) => {
    const logged = payloadForLog(url, { guestName: '山田' });
    expect(logged.payload).toBe(NOT_LOGGED);
    expect(logged.url).not.toContain('?');
  });

  it('パスの中の合言葉を伏せ、店や予約の ID は残す', () => {
    const id = 'b1e2c3d4-0000-4000-8000-000000000001';
    expect(payloadForLog(`/v1/booking/${'a'.repeat(43)}/cancel`, {}).url).toBe(
      '/v1/booking/:secret/cancel',
    );
    // 通知の URL に使う短い形
    expect(payloadForLog('/v1/booking/m0123456789a/cancel', {}).url).toBe(
      '/v1/booking/:secret/cancel',
    );
    expect(payloadForLog(`/v1/business/stores/${id}/me`, {}).url).toBe(
      `/v1/business/stores/${id}/me`,
    );
  });

  it('例外の文面から値を落とし、制約の名前は残す', () => {
    const error = new Error(
      'Invalid `prisma.guests.create()` invocation:\n{ name: "山田 太郎", phone: "+819012345678" }\n\nnew row violates check constraint "guests_phone_check" for value "山田 太郎" 09012345678',
    );
    const text = JSON.stringify(describeErrorForLog(error));
    expect(text).toContain('guests_phone_check');
    expect(text).not.toMatch(/山田|9012345678/);
  });
});
