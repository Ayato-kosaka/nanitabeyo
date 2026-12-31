import {
  describeErrorForLog,
  NOT_LOGGED,
  payloadForLog,
  queryParamsForLog,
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
    // 経路の照合は、大文字・小文字と、末尾の «/» を区別しない
    '/v1/dish-reviews/x/comments/',
    '/V1/Dish-Reviews/x/Comments',
    '/v1/restaurants/x/replies/',
    '/v1/restaurants/x/REPLIES',
    '/v1/content-reports/',
    '/v1/Content-Reports',
    '/v1/restaurant-reports/?a=1',
    '/V1/RESTAURANT-REPORTS/',
    '/v1/Business/stores/x/guests',
  ])('%s は本文もクエリも出さない', (url) => {
    const logged = payloadForLog(url, { guestName: '山田' });
    expect(logged.payload).toBe(NOT_LOGGED);
    expect(logged.url).not.toContain('?');
  });

  it('お客様の情報と、コメント・通報・報告の本文、掲載の停止の理由を扱う SQL の引数は出さない', () => {
    for (const query of [
      'INSERT INTO "dev"."dish_review_comments" ("id","body") VALUES ($1,$2)',
      'INSERT INTO "public"."content_reports" ("reason_text") VALUES ($1)',
      'UPDATE "dev"."restaurant_reports" SET "resolution_note" = $1',
      'INSERT INTO "dev"."restaurant_media_stops" ("reason","stopped_by") VALUES ($1,$2)',
      'SELECT 1 FROM dish_review_comments comment WHERE comment.body = $1',
      'SELECT "booking"."guests"."id" FROM "booking"."guests" WHERE "phone" = $1',
      'SELECT 1 FROM business.audit_logs log WHERE log.target_id = $1',
    ])
      expect([query, queryParamsForLog(query, '["本文"]')]).toEqual([
        query,
        NOT_LOGGED,
      ]);
    const query = 'SELECT 1 FROM "dev"."dish_media" WHERE "id" = $1';
    expect(queryParamsForLog(query, `["${'a'.repeat(300)}"]`)).toHaveLength(
      200,
    );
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
