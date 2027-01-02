import { randomUUID } from 'node:crypto';
import type {
  DeviceCode,
  DeviceCredential,
  DeviceHeartbeatResult,
  Me,
  MemberSummary,
  RestaurantCandidate,
  RoleSummary,
  SecondFactorEnrollment,
  StaffMember,
  StaffSummary,
} from '@shared/contracts/identity';
import { hashSecret } from '../../src/core/business/secrets';
import { totpCode, totpStep } from '../../src/v1/business/identity/totp';
import { startTestApi, type Caller, type TestApi } from './support/api';
import { createTestUser, type TestUser } from './support/auth';
import { createTestRestaurant, createTestStore } from './support/store';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());

const login = (): TestUser & { call: Caller } => {
  const user = createTestUser();
  const authorization = `Bearer ${user.token}`;
  return { ...user, call: api.caller({ authorization }) };
};
/** 認証アプリの役（«secret» を手で打ち込んだのと同じ） */
const fromBase32 = (text: string) => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...text]
    .map((char) => alphabet.indexOf(char).toString(2).padStart(5, '0'))
    .join('');
  return Buffer.from(
    (bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)),
  );
};
const ORGANIZATIONS = '/v1/business/organizations';

describe('事業者と店を作る', () => {
  it('登録したてのログインが、事業者 → 店 → 自分の一覧まで通る', async () => {
    const me = login();
    const id = randomUUID();
    const input = { id, name: 'テスト商店', memberName: '佐藤' };
    const first = await me.call('post', ORGANIZATIONS, input);
    expect(first).toMatchObject({ status: 201, data: { id } });
    // 返事が届かずに送り直しても 1 つだけ
    expect((await me.call('post', ORGANIZATIONS, input)).data).toEqual(
      first.data,
    );
    expect((await login().call('post', ORGANIZATIONS, input)).code).toBe(
      'ALREADY_EXISTS',
    );

    const name = `海鮮どんや ${id.slice(0, 6)}`;
    const restaurantId = await createTestRestaurant(api, name);
    const found = await me.call<RestaurantCandidate[]>(
      'get',
      `/v1/business/restaurants?q=${encodeURIComponent('どんや')}`,
    );
    expect(found.data).toContainEqual({
      id: restaurantId,
      name,
      address: '東京都',
      isVerifiedByOther: false,
    });

    const stores = `${ORGANIZATIONS}/${id}/stores`;
    const created = await me.call('post', stores, { restaurantId });
    expect(created.status).toBe(201);
    const again = await me.call('post', stores, { restaurantId });
    expect([again.status, again.code]).toEqual([
      409,
      'STORE_ALREADY_REGISTERED',
    ]);
    // 認証の済んでいない店は、別の事業者も名乗れる（どちらが本物かは認証で決まる）
    const rival = await createTestStore(api);
    expect(
      (
        await rival.owner.call(
          'post',
          `${ORGANIZATIONS}/${rival.organizationId}/stores`,
          { restaurantId },
        )
      ).status,
    ).toBe(201);

    const mine = await me.call<Me>('get', '/v1/business/me');
    expect(mine.data.organizations).toEqual([
      expect.objectContaining({ id, name: 'テスト商店' }),
    ]);
    expect(mine.data.organizations[0].permissions).toContain('store:create');
    expect(mine.data.stores).toEqual([
      expect.objectContaining({
        id: created.data.id,
        name,
        status: 'unverified',
        role: 'owner',
        timeZone: 'Asia/Tokyo',
        dayEndHour: 29,
        openInboxCount: 0,
      }),
    ]);
    const actions = await api.db.audit_logs.findMany({
      where: { organization_id: id },
      select: { action: true, session_ref: true, request_id: true },
      orderBy: { created_at: 'asc' },
    });
    expect(actions.map(({ action }) => action)).toEqual([
      'organization.created',
      'store.created',
    ]);
    expect(actions[1].session_ref).toBe(me.sessionId);
    expect(actions[1].request_id).not.toBeNull();
  });

  it('受付管理の件数に、受信の通知を含めない', async () => {
    const store = await createTestStore(api);
    await api.db.inbox_items.createMany({
      data: ['new', 'changed', 'cancelled', 'waitlist', 'request'].map(
        (kind) => ({ store_id: store.storeId, kind }),
      ),
    });
    const { data } = await store.owner.call<Me>('get', '/v1/business/me');
    expect(data.stores.map((one) => one.openInboxCount)).toEqual([1]);
  });

  it('同時に 5 回作っても 1 つ', async () => {
    const me = login();
    const input = { id: randomUUID(), name: '同時', memberName: '佐藤' };
    const replies = await Promise.all(
      Array.from({ length: 5 }, () => me.call('post', ORGANIZATIONS, input)),
    );
    expect(replies.map((reply) => reply.status)).toEqual(Array(5).fill(201));
    expect(await api.db.members.count({ where: { user_id: me.userId } })).toBe(
      1,
    );
  });

  it('店とスタッフも、同じ ID なら同時に 5 回作っても 1 つ。ほかの店の ID は使えない', async () => {
    const store = await createTestStore(api);
    const rival = await createTestStore(api);
    const five = (send: () => Promise<{ status: number }>) =>
      Promise.all(Array.from({ length: 5 }, send)).then((replies) =>
        replies.map((reply) => reply.status),
      );
    const newStore = { id: randomUUID(), displayName: '2 号店', isDemo: true };
    const stores = `${ORGANIZATIONS}/${store.organizationId}/stores`;
    expect(
      await five(() => store.owner.call('post', stores, newStore)),
    ).toEqual(Array(5).fill(201));
    expect(
      await api.db.audit_logs.count({
        where: { store_id: newStore.id, action: 'store.created' },
      }),
    ).toBe(1);

    const person = { id: randomUUID(), name: '新人' };
    const add = (from: typeof store) =>
      from.manager.call('post', from.path('/staff'), person);
    expect(await five(() => add(store))).toEqual(Array(5).fill(201));
    expect(await api.db.staff.count({ where: { id: person.id } })).toBe(1);

    expect((await add(rival)).code).toBe('ALREADY_EXISTS');
    const taken = await rival.owner.call(
      'post',
      `${ORGANIZATIONS}/${rival.organizationId}/stores`,
      newStore,
    );
    expect([taken.status, taken.code]).toEqual([409, 'ALREADY_EXISTS']);
  });

  it('まちがった入力は 400 で、どの項目かが分かる。送った値は返さない', async () => {
    const reply = await login().call('post', ORGANIZATIONS, {
      name: '',
      memberName: '佐藤',
      contactEmail: 'ひみつの値',
    });
    expect([reply.status, reply.code]).toEqual([400, 'VALIDATION_ERROR']);
    const text = JSON.stringify(reply.body);
    expect(text).toContain('contactEmail');
    expect(text).not.toContain('ひみつの値');
  });

  it('人と役割の一覧は、許された役割だけが見られる', async () => {
    const store = await createTestStore(api);
    const base = `${ORGANIZATIONS}/${store.organizationId}`;
    const members = await store.owner.call<MemberSummary[]>(
      'get',
      `${base}/members`,
    );
    expect(members.data).toHaveLength(4);
    expect(members.data.filter((member) => member.isMe)).toEqual([
      expect.objectContaining({
        id: store.owner.memberId,
        roles: [{ role: 'owner', storeId: null, groupId: null }],
      }),
    ]);
    const roles = await store.owner.call<RoleSummary[]>('get', `${base}/roles`);
    expect(roles.data.map((role) => role.role)).toEqual([
      'owner',
      'admin',
      'manager',
      'staff',
      'viewer',
    ]);
    expect((await store.staff.call('get', `${base}/members`)).code).toBe(
      'PERMISSION_DENIED',
    );
    expect((await login().call('get', `${base}/members`)).code).toBe(
      'ORGANIZATION_NOT_FOUND',
    );
  });
});

describe('二段階', () => {
  const base = '/v1/business/me/second-factor';
  const enroll = async (me: { call: Caller }) => {
    const begun = await me.call<SecondFactorEnrollment>('post', base);
    const secret = fromBase32(begun.data.secret);
    const codeAt = (offset: number) => ({
      code: totpCode(secret, totpStep(Date.now()) + offset),
    });
    const done = await me.call<{ recoveryCodes: string[] }>(
      'post',
      `${base}/confirm`,
      codeAt(0),
    );
    return { codeAt, recoveryCodes: done.data.recoveryCodes };
  };

  it('登録 → 確認 → 同じ 6 桁は 2 度使えない → 復旧コードは 1 回だけ', async () => {
    const me = login();
    const { codeAt, recoveryCodes } = await enroll(me);
    expect(recoveryCodes).toHaveLength(10);
    const state = await me.call<Me>('get', '/v1/business/me');
    expect(state.data.secondFactor.isEnrolled).toBe(true);
    expect(state.data.secondFactor.verifiedAt).not.toBeNull();

    const replay = await me.call('post', `${base}/verify`, codeAt(0));
    expect(replay.code).toBe('SECOND_FACTOR_CODE_INVALID');
    expect((await me.call('post', `${base}/verify`, codeAt(1))).status).toBe(
      204,
    );
    const code = { code: recoveryCodes[0].toLowerCase() };
    expect((await me.call('post', `${base}/recover`, code)).status).toBe(204);
    expect((await me.call('post', `${base}/recover`, code)).code).toBe(
      'SECOND_FACTOR_CODE_INVALID',
    );
    // DB に平文の秘密を置かない
    const row = await api.db.second_factors.findFirstOrThrow({
      where: { user_id: me.userId },
    });
    expect(Buffer.from(row.secret_enc).length).toBeGreaterThan(20);
  });

  it('同時に 12 回まちがえても、照合は 5 回まで。そのあとは正しい番号も止まる', async () => {
    const me = login();
    const { codeAt } = await enroll(me);
    const codes = await Promise.all(
      Array.from(
        { length: 9 },
        async () =>
          (await me.call('post', `${base}/verify`, { code: '000000' })).code,
      ),
    );
    expect(
      codes.filter((code) => code === 'SECOND_FACTOR_CODE_INVALID'),
    ).toHaveLength(5);
    expect((await me.call('post', `${base}/verify`, codeAt(1))).status).toBe(
      429,
    );
  });
});

describe('共用端末の登録と名簿', () => {
  it('登録コードの総当たりは、Authorization を毎回変えても制限する', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 22; i++) {
      const caller = api.caller({
        authorization: `Bearer changed-${i}`,
        'x-forwarded-for': '203.0.117.1',
      });
      const { status } = await caller('post', '/v1/business/devices/claim', {
        code: 'ABCD-2345',
      });
      statuses.push(status);
    }
    expect(statuses.slice(0, 20)).not.toContain(429);
    expect(statuses.slice(20)).toEqual([429, 429]);
  });

  it('コードを出す → 端末で打つ → 使える。コードは 1 回だけ', async () => {
    const store = await createTestStore(api);
    const issued = await store.manager.call<DeviceCode>(
      'post',
      store.path('/device-codes'),
      { name: '厨房', maxRole: 'staff' },
    );
    expect(issued.data.code).toMatch(/^[2-9A-Z]{4}-[2-9A-Z]{4}$/);
    const claim = () =>
      api.caller()<DeviceCredential>('post', '/v1/business/devices/claim', {
        code: issued.data.code.toLowerCase(),
      });
    const replies = await Promise.all([claim(), claim(), claim()]);
    const [claimed, ...rest] = replies.filter((reply) => reply.status === 201);
    expect(rest).toHaveLength(0);
    expect(claimed.data).toMatchObject({
      name: '厨房',
      storeId: store.storeId,
    });

    const headers = { authorization: `Device ${claimed.data.key}` };
    const device = api.caller(headers);
    const roster = await device<StaffMember[]>(
      'get',
      store.path('/staff-roster'),
    );
    expect(roster.data.map((person) => person.name).sort()).toEqual([
      'ホール',
      '店長',
    ]);
    // 厨房の端末では、店長の PIN を入れても店長の操作は許せない
    const manager = store.device.manager;
    const session = await device('post', store.path('/staff-session'), {
      staffId: manager.id,
      pin: manager.pin,
    });
    const asManager = api.caller({
      ...headers,
      'x-staff-session': session.data.token,
    });
    const frozen = await asManager(
      'post',
      store.path('/mutations'),
      store.mutation({ type: 'day.freeze' }),
    );
    expect(frozen.data.results[0].code).toBe('forbidden');
  });

  it('鍵の入れ替え: 旧い鍵は 24 時間だけ通り、そのあと使われたら端末ごと止める', async () => {
    const store = await createTestStore(api);
    const where = { id: store.device.id };
    await api.db.devices.update({
      where,
      data: { token_rotated_at: new Date(Date.now() - 2 * 86_400_000) },
    });
    const beat = async (call: Caller, acceptsNewKey: boolean) =>
      (
        await call<DeviceHeartbeatResult>(
          'post',
          store.path('/device-heartbeat'),
          { acceptsNewKey, pendingCount: 3, lastSyncedSeq: 7 },
        )
      ).data.newKey;
    expect(await beat(store.device.call, false)).toBeNull();
    const key = await beat(store.device.call, true);
    expect(key).toMatch(/^nbd_/);
    const renewed = api.caller({ authorization: `Device ${key}` });
    const path = store.path('/staff-roster');
    expect((await renewed('get', path)).status).toBe(200);
    expect((await store.device.call('get', path)).status).toBe(200);
    expect(await api.db.devices.findUniqueOrThrow({ where })).toMatchObject({
      token_hash: hashSecret(key!),
      pending_count: 3,
    });
    await api.db.devices.update({
      where,
      data: { previous_valid_until: new Date(Date.now() - 1000) },
    });
    expect((await store.device.call('get', path)).code).toBe('DEVICE_REVOKED');
    expect((await renewed('get', path)).code).toBe('DEVICE_REVOKED');
  });

  it('名簿: 足す・PIN を決める・簡単な PIN と長さ違いを断る・PIN を替えると交代になる', async () => {
    const store = await createTestStore(api);
    const added = await store.manager.call('post', store.path('/staff'), {
      name: '新人',
    });
    const pin = (value: string) =>
      store.manager.call('put', store.path(`/staff/${added.data.id}/pin`), {
        pin: value,
      });
    expect((await pin('1234')).code).toBe('PIN_TOO_SIMPLE');
    expect((await pin('481592')).code).toBe('PIN_LENGTH');
    expect((await pin('7302')).status).toBe(204);
    const operator = await store.device.signIn({
      id: added.data.id,
      pin: '7302',
    });
    const write = async () =>
      (
        await operator(
          'post',
          store.path('/mutations'),
          store.mutation(store.newReservation()),
        )
      ).status;
    expect(await write()).toBe(200);
    expect((await pin('9150')).status).toBe(204);
    expect(await write()).toBe(401);
    const list = await store.manager.call<StaffSummary[]>(
      'get',
      store.path('/staff'),
    );
    expect(list.data.find((row) => row.id === added.data.id)).toMatchObject({
      hasPin: true,
      isPinBlocked: false,
    });
    expect(JSON.stringify(list.body)).not.toContain('hash');
  });
});
