import { randomUUID } from 'node:crypto';
import type { GuestDetail, GuestList } from '@shared/contracts/guests';
import type { MutationsResult } from '@shared/contracts/ledger';
import { startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import { createTestStore, type TestStore } from './support/store';

/** #2391 DB に保存できない文字: U+0000 と、途中で切れた絵文字 */
const UNSTORABLE = ['a\0', 'a\uD83D'];

let api: TestApi;
let store: TestStore;
beforeAll(async () => {
  api = await startTestApi();
  store = await createTestStore(api);
});
afterAll(() => api?.close());

const addGuest = async () => {
  const { data } = await store.staff.call<GuestDetail>(
    'post',
    store.path('/guests'),
    { id: randomUUID(), name: '見本 花子' },
  );
  return data;
};
const createPerson = async () => {
  const { userId: id, token } = createTestUser();
  await api.db.users.create({
    data: { id, username: `u_${id.slice(0, 8)}`, preferred_locale: 'ja' },
  });
  return { id, call: api.caller({ authorization: `Bearer ${token}` }) };
};

describe('店舗向けの入力', () => {
  it.each(['note', 'preferences', 'company', 'nameKana'])(
    'お客様の %s は 400 で断り、登録済みの内容を変えない',
    async (field) => {
      const { id, lockNo } = await addGuest();
      const patch = (value: string) =>
        store.staff.call<GuestDetail>('patch', store.path(`/guests/${id}`), {
          lockNo,
          [field]: value,
        });
      for (const text of UNSTORABLE) {
        const { status, code } = await patch(text);
        expect([text, status, code]).toEqual([text, 400, 'VALIDATION_ERROR']);
      }
      // 普通の絵文字と改行は保存できる
      const { data } = await patch('👨‍👩‍👧 1 行目\n2 行目');
      expect(data).toMatchObject({
        id,
        lockNo: lockNo + 1,
        [field]: '👨‍👩‍👧 1 行目\n2 行目',
      });
    },
  );

  it('お客様の検索は 400 で断る', async () => {
    const search = (q: string) =>
      store.staff.call<GuestList>('get', store.path(`/guests?q=${q}`));
    expect((await search('a%00')).status).toBe(400);
    expect((await search(encodeURIComponent('👨‍👩‍👧'))).status).toBe(200);
  });

  it('台帳の操作は、その 1 件だけを断り、同じ束の残りは取り込む', async () => {
    const one = (guestRequest: string) =>
      store.mutation(
        store.newReservation({
          details: { ...store.newReservation().details, guestRequest },
        }),
      ).mutations[0];
    const [first, last] = [one('窓側の席'), one('👶 1 名')];
    const broken = UNSTORABLE.map(one);
    const reply = await store.staff.call<MutationsResult>(
      'post',
      store.path('/mutations'),
      { mutations: [first, ...broken, last] },
    );
    expect(reply.status).toBe(200);
    expect(
      reply.data.results.map(({ mutationId, code }) => [mutationId, code]),
    ).toEqual([
      [first.mutationId, 'ok'],
      ...broken.map(({ mutationId }) => [mutationId, 'invalid_input']),
      [last.mutationId, 'ok'],
    ]);
  });
});

describe('一般向けの入力', () => {
  it('プロフィールは 400 で断り、登録済みの内容を変えない', async () => {
    const { id, call } = await createPerson();
    const saved = () => api.db.users.findUniqueOrThrow({ where: { id } });
    const before = await saved();
    for (const text of UNSTORABLE) {
      for (const field of ['display_name', 'bio']) {
        const reply = await call('post', '/v1/users/me', { [field]: text });
        expect([field, text, reply.status]).toEqual([field, text, 400]);
        expect(reply.body).toMatchObject({ errorCode: 'VALIDATION_ERROR' });
      }
    }
    expect(await saved()).toEqual(before);
    await call('post', '/v1/users/me', { bio: '🍜\n好き' });
    expect((await saved()).bio).toBe('🍜\n好き');
  });

  it('動作の記録は、切れた絵文字を含んでも、まとめて受け取る', async () => {
    const { call } = await createPerson();
    const log = (text: string) => ({
      event_name: 'test',
      path_name: '/',
      payload: { text },
      error_level: 'log',
      created_at: new Date().toISOString(),
    });
    const { status } = await call('post', '/v1/logs/frontend/batch', {
      logs: ['ok', ...UNSTORABLE].map(log),
    });
    expect(status).toBe(201);
  });
});
