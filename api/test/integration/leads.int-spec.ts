import { randomUUID } from 'node:crypto';
import type { Page } from '@shared/contracts/common';
import {
  LEAD_PRIVACY_VERSION,
  LEAD_RETENTION_DAYS,
  type CreateLeadInput,
  type LeadView,
} from '@shared/contracts/leads';
import { LeadsService } from '../../src/v1/business/leads/leads.service';
import { startTestApi, type Caller, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import { passSecondFactor } from './support/store';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
beforeEach(() => api.db.leads.deleteMany());

let visitor = 0;
/** 回数の上限は IP ごとなので、1 件ごとに別の人にする */
const visit = (): Caller =>
  api.caller({ 'x-forwarded-for': `203.0.113.${(visitor++ % 250) + 1}` });
const input = (extra: Partial<CreateLeadInput> = {}): CreateLeadInput => ({
  id: randomUUID(),
  storeName: '見本食堂 本店',
  contactName: '見本 太郎',
  email: `lead-${randomUUID()}@example.com`,
  hasConsented: true,
  privacyVersion: LEAD_PRIVACY_VERSION,
  elapsedMs: 40_000,
  ...extra,
});
const signIn = () => {
  const user = createTestUser();
  const call = api.caller({ authorization: `Bearer ${user.token}` });
  return { ...user, call };
};
const send = (body: object, caller = visit()) =>
  caller('post', '/v1/business/leads', body);
const saved = (id: string) => api.db.leads.findUniqueOrThrow({ where: { id } });

describe('申込みの受付', () => {
  it('ログインせずに送信でき、保存期間を付けて保存する。返事に内容を含めない', async () => {
    const body = input({
      phone: '03-1234-5678',
      message: ' 席は30席です。 ',
      landingPath: '/',
      referrerHost: 'example.com',
      utm: { source: 'flyer' },
    });
    const reply = await send(body);
    expect(reply.status).toBe(202);
    expect(reply.data).toEqual({ accepted: true });

    const lead = await saved(body.id);
    expect(lead).toMatchObject({
      store_name: '見本食堂 本店',
      contact_name: '見本 太郎',
      email: body.email,
      phone_e164: '+81312345678',
      message: '席は30席です。',
      utm: { source: 'flyer' },
      status: 'new',
      privacy_version: LEAD_PRIVACY_VERSION,
      first_replied_at: null,
    });
    const days =
      (lead.purge_after!.getTime() - lead.received_at.getTime()) / 86_400_000;
    expect(days).toBe(LEAD_RETENTION_DAYS);
  });

  it.each([
    ['店舗名が空', { storeName: '  ' }, 'storeName'],
    ['氏名が無い', { contactName: undefined }, 'contactName'],
    ['メールアドレスの形式が違う', { email: 'example.com' }, 'email'],
    ['電話番号の桁が足りない', { phone: '03-1234' }, 'phone'],
    ['相談内容が長すぎる', { message: 'あ'.repeat(1001) }, 'message'],
    ['同意していない', { hasConsented: false as true }, 'hasConsented'],
  ])('%s: 保存せず、直す項目を返す', async (_name, extra, path) => {
    const reply = await send(input(extra));
    expect(reply.status).toBe(400);
    expect(reply.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(reply.body)).toContain(`"path":"${path}"`);
    expect(await api.db.leads.count()).toBe(0);
  });

  it('同じ申込みの送信し直しは 1 件のまま、変更した内容に更新する', async () => {
    const body = input();
    await Promise.all([send(body), send(body), send(body)]);
    const reply = await send({ ...body, contactName: '見本 花子' });
    expect(reply.status).toBe(202);
    expect(await api.db.leads.count()).toBe(1);
    expect((await saved(body.id)).contact_name).toBe('見本 花子');
  });

  it('対応を始めた申込みは、送信し直しで変わらない', async () => {
    const body = input();
    await send(body);
    await api.db.leads.update({
      where: { id: body.id },
      data: { status: 'in_progress' },
    });
    expect((await send({ ...body, contactName: '別の人' })).status).toBe(202);
    expect((await saved(body.id)).contact_name).toBe('見本 太郎');
  });

  it.each([
    ['隠し欄に値がある', { website: 'https://example.com' }],
    ['開いてすぐ送信された', { elapsedMs: 300 }],
    [
      'リンクが並んでいる',
      { message: 'https://a.example https://b.example https://c.example' },
    ],
  ])(
    '自動投稿の疑い（%s）: 通常と同じ返事で、迷惑として保存する',
    async (_name, extra) => {
      const body = input(extra);
      const reply = await send(body);
      expect([reply.status, reply.data]).toEqual([202, { accepted: true }]);
      expect((await saved(body.id)).status).toBe('spam');
    },
  );

  it('回数の上限: 同じメールアドレスは 1 日 5 件まで、同じ接続元は 1 分 10 件まで', async () => {
    const email = 'same@example.com';
    const replies = await Promise.all(
      Array.from({ length: 7 }, () => send(input({ email }))),
    );
    expect(replies.filter(({ status }) => status === 202)).toHaveLength(5);
    expect(replies.filter(({ status }) => status === 429)).toHaveLength(2);

    const sameVisitor = visit();
    const statuses: number[] = [];
    for (let count = 0; count < 11; count++)
      statuses.push((await send(input(), sameVisitor)).status);
    expect(statuses.at(-1)).toBe(429);
    expect(statuses.filter((status) => status === 202)).toHaveLength(10);
  });
});

describe('運営の対応', () => {
  const operator = async () => {
    const user = signIn();
    await api.db.operators.create({
      data: { user_id: user.userId, role: 'support' },
    });
    await passSecondFactor(api, user);
    return user.call;
  };
  const list = async (call: Caller, query = '') =>
    (await call<Page<LeadView>>('get', `/v1/admin/leads${query}`)).data;

  it('運営でない人には、あることも教えない', async () => {
    const user = signIn();
    expect((await user.call('get', '/v1/admin/leads')).status).toBe(404);
    expect((await visit()('get', '/v1/admin/leads')).status).toBe(401);
  });

  it('待たせている順に並び、返信を記録すると対応中になる。最初の返信時刻は変わらない', async () => {
    const call = await operator();
    const bodies = [input(), input(), input({ website: 'x' })];
    for (const body of bodies) await send(body);
    const first = await list(call, '?limit=1');
    expect(first.items.map(({ id }) => id)).toEqual([bodies[0].id]);
    const second = await list(call, `?limit=1&cursor=${first.nextCursor}`);
    expect(second.items.map(({ id }) => id)).toEqual([bodies[1].id]);
    expect(second.nextCursor).toBeNull();
    expect((await list(call, '?status=spam')).items).toHaveLength(1);

    const path = `/v1/admin/leads/${bodies[0].id}`;
    const replied = await call<LeadView>('patch', path, { hasReplied: true });
    expect(replied.data.status).toBe('in_progress');
    const again = await call<LeadView>('patch', path, {
      hasReplied: true,
      status: 'won',
      operatorNote: '4月から利用開始',
    });
    expect(again.data).toMatchObject({
      status: 'won',
      operatorNote: '4月から利用開始',
      firstRepliedAtMs: replied.data.firstRepliedAtMs,
    });
    expect((await list(call, '?status=closed')).items).toHaveLength(1);
    expect((await call('patch', path, {})).status).toBe(400);
  });

  it('保存期間を過ぎたら、だれかが分かる項目だけを削除する', async () => {
    const [old, recent] = [input({ message: '相談' }), input()];
    await send(old);
    await send(recent);
    await api.db.leads.update({
      where: { id: old.id },
      data: { purge_after: new Date(Date.now() - 1000), status: 'won' },
    });
    const service = api.get(LeadsService);
    expect(await service.purge()).toBe(1);
    expect(await service.purge()).toBe(0);
    expect(await saved(old.id)).toMatchObject({
      store_name: null,
      email: null,
      message: null,
      status: 'won',
    });
    expect((await saved(recent.id)).email).toBe(recent.email);
  });
});
