import { randomUUID } from 'node:crypto';
import type { LpEventsInput } from '@shared/contracts/lpEvents';
import { AppLoggerService } from '../../src/core/logger/logger.service';
import { startTestApi, type TestApi } from './support/api';

let api: TestApi;
let log: jest.SpyInstance;
beforeAll(async () => {
  api = await startTestApi();
  log = jest
    .spyOn(api.get(AppLoggerService), 'logFrontendEvent')
    .mockResolvedValue(undefined);
});
beforeEach(() => log.mockClear());
afterAll(() => api?.close());

let visitor = 0;
const send = (body: object, agent = 'Mozilla/5.0 (iPhone)') =>
  api.caller({
    'x-forwarded-for': `203.0.113.${(visitor++ % 250) + 1}`,
    'user-agent': agent,
  })('post', '/v1/lp/events', body);
const visit = (extra: Partial<LpEventsInput> = {}): LpEventsInput => ({
  site: 'consumer',
  visitId: randomUUID(),
  path: '/en/',
  language: 'en-US',
  viewport: 'phone',
  referrerHost: 'search.example',
  utm: { source: 'flyer', campaign: 'spring_2027' },
  events: [
    { name: 'view', atMs: 0 },
    { name: 'store_click', atMs: 4_000, id: 'ios', section: 'top' },
  ],
  ...extra,
});

describe('紹介サイトの計測', () => {
  it('ログインせずに送信でき、アプリの行動の記録と同じ形で残す', async () => {
    const body = visit();
    expect((await send(body)).status).toBe(204);
    expect(log).toHaveBeenCalledTimes(2);
    const [[view], [click]] = log.mock.calls;
    expect(click).toMatchObject({
      event_name: 'lp_store_click',
      user_id: null,
      path_name: '/en/',
      created_app_version: 'lp-consumer',
      payload: {
        site: 'consumer',
        visit_id: body.visitId,
        utm_source: 'flyer',
        utm_medium: null,
        target: 'ios',
        section: 'top',
        elapsed_ms: 4_000,
      },
    });
    expect(Date.parse(click.created_at) - Date.parse(view.created_at)).toBe(
      4_000,
    );
    // 閲覧者を特定できる値を残さない
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/203\.0\.113|iPhone/);
  });

  it('想定しない utm と参照元は、その項目だけを除いて残す', async () => {
    const body = visit({
      utm: { source: 'taro@example.com', medium: 'qr' },
      referrerHost: 'a b',
    });
    expect((await send(body)).status).toBe(204);
    expect(log.mock.calls[0][0].payload).toMatchObject({
      utm_source: null,
      utm_medium: 'qr',
      referrer_host: null,
    });
    // 紹介サイトは utm を 60 文字で切るため、絵文字が途中で切れることがある（#2391）
    log.mockClear();
    const cut = visit({ utm: { source: 'a\uD83D', medium: 'qr' } });
    expect((await send(cut)).status).toBe(204);
    expect(log.mock.calls[0][0].payload).toMatchObject({
      utm_source: null,
      utm_medium: 'qr',
    });
  });

  it.each([
    ['一覧に無い名前', { events: [{ name: 'keylog', atMs: 0 }] }],
    [
      '自由な文を含む項目',
      { events: [{ name: 'form_error', atMs: 0, id: '見本 太郎' }] },
    ],
    ['検索語を含む URL', { path: '/?q=taro@example.com' }],
    ['件数が多すぎる', { events: Array(21).fill({ name: 'view', atMs: 0 }) }],
  ])('%s: 断り、記録しない', async (_name, extra) => {
    const reply = await send({ ...visit(), ...extra });
    expect(reply.status).toBe(400);
    expect(log).not.toHaveBeenCalled();
  });

  it('自動の閲覧は、受け付けたように返して記録しない', async () => {
    const reply = await send(
      visit(),
      'Mozilla/5.0 (compatible; Examplebot/2.1)',
    );
    expect(reply.status).toBe(204);
    expect(log).not.toHaveBeenCalled();
  });
});
