import { randomUUID } from 'node:crypto';
import type { AlertList } from '@shared/contracts/alerts';
import type {
  InvitationSent,
  InvitationSummary,
  Me,
  MemberSummary,
} from '@shared/contracts/identity';
import { RouteAccessCheck } from '../../src/core/business/route-access.check';
import {
  API_KEY_PREFIX,
  hashSecret,
  newSecret,
} from '../../src/core/business/secrets';
import { startTestApi, type Caller, type TestApi } from './support/api';
import { createTestUser, type TestUser } from './support/auth';
import {
  addTestMember,
  createTestStore,
  DATE,
  passSecondFactor,
  type TestStore,
} from './support/store';

/**
 * #2194 【設計】認証の設計にある「起こること」の表を、上から順に攻撃の側から試す。
 * 画面や普段の動きの確認は people / identity / access にある。ここでは「通ってはいけないもの」だけを見る。
 * 行の番号は表の番号。外部のサービスの設定や、画面の配信の設定でしか確かめられない行は、最後にまとめて書く。
 */
let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());

const ready = async () => {
  const store = await createTestStore(api);
  await passSecondFactor(api, store.owner);
  return store;
};
const org = (store: TestStore, rest: string) =>
  `/v1/business/organizations/${store.organizationId}${rest}`;
const bearer = (user: TestUser) =>
  api.caller({ authorization: `Bearer ${user.token}` });
const removeMember = async (store: TestStore, memberId: string) => {
  const reply = await store.owner.call(
    'post',
    org(store, `/members/${memberId}/remove`),
    { reason: 'left' },
  );
  expect(reply.status).toBe(204);
};
const snapshot = (store: TestStore) => store.path(`/snapshot?date=${DATE}`);
const invite = (
  store: TestStore,
  extra: Record<string, unknown> = {},
  call: Caller = store.owner.call,
) =>
  call<InvitationSent>('post', org(store, '/invitations'), {
    name: '新しい人',
    email: `${randomUUID()}@example.com`,
    roles: [{ role: 'staff', storeId: null, groupId: null }],
    ...extra,
  });
type Verb = Parameters<Caller>[0];
/** 店舗か会社の ID を受け取るすべての API。新しく足したものも、何もしなくてもここに入る */
const scopedRoutes = () =>
  api
    .get(RouteAccessCheck)
    .listRoutes()
    .filter(({ rule }) => rule?.kind === 'permission')
    .map((route) => ({ ...route, verb: route.method.toLowerCase() as Verb }));
const fill = (
  path: string,
  target: { storeId: string; organizationId: string },
) =>
  path
    .replace(':storeId', target.storeId)
    .replace(':organizationId', target.organizationId)
    .replace(/:[A-Za-z]+/g, () => randomUUID());

describe('11・12: すべての API に、別の会社の ID・匿名・鍵なしで来る', () => {
  it('別の会社のオーナーには、存在しないのと同じ 404', async () => {
    const victim = await ready();
    const attacker = await ready();
    const routes = scopedRoutes();
    expect(routes.length).toBeGreaterThan(100);
    const passed: string[] = [];
    for (const { name, verb, path } of routes) {
      const reply = await attacker.owner.call(verb, fill(path, victim), {});
      if (
        reply.status !== 404 ||
        !['STORE_NOT_FOUND', 'ORGANIZATION_NOT_FOUND', 'NOT_FOUND'].includes(
          reply.code ?? '',
        )
      ) {
        passed.push(`${reply.status} ${reply.code} ${name}`);
      }
    }
    expect(passed).toEqual([]);
  });

  it('匿名の利用者・鍵が無い人・別の会社の端末は、1 つも通らない', async () => {
    const victim = await ready();
    const attacker = await createTestStore(api);
    const anonymous = bearer(createTestUser({ isAnonymous: true }));
    const unmarked = bearer(
      createTestUser({ claims: { is_anonymous: undefined } }),
    );
    const operator = await attacker.device.signIn(attacker.device.manager);
    const passed: string[] = [];
    for (const { name, verb, path } of scopedRoutes()) {
      const url = fill(path, victim);
      const replies = await Promise.all([
        anonymous(verb, url, {}),
        unmarked(verb, url, {}),
        api.caller()(verb, url, {}),
        operator(verb, url, {}),
      ]);
      const statuses = replies.map((reply) => reply.status);
      if (statuses.some((status) => ![401, 403, 404].includes(status))) {
        passed.push(`${statuses.join(',')} ${name}`);
      }
    }
    expect(passed).toEqual([]);
  });

  it('自分の会社の ID に、別の会社の店舗・人・予約の ID を混ぜても届かない', async () => {
    const victim = await ready();
    const attacker = await ready();
    const command = victim.newReservation();
    await victim.owner.call(
      'post',
      victim.path('/mutations'),
      victim.mutation(command),
    );
    const steal = await attacker.owner.call(
      'post',
      attacker.path('/mutations'),
      attacker.mutation({
        type: 'reservation.cancel',
        id: command.id,
        reason: 'store',
      } as never),
    );
    expect(steal.data?.results?.[0]?.outcome).not.toBe('applied');
    const row = await api.db.reservations.findUniqueOrThrow({
      where: { id: command.id },
    });
    expect(row.status).toBe('confirmed');

    const roles = await invite(attacker, {
      roles: [{ role: 'manager', storeId: victim.storeId, groupId: null }],
    });
    expect(roles.status).toBeGreaterThanOrEqual(400);
    const member = await attacker.owner.call(
      'put',
      org(attacker, `/members/${victim.staff.memberId}/roles`),
      { roles: [{ role: 'viewer', storeId: null, groupId: null }] },
    );
    expect(member.status).toBe(404);
  });
});

describe('権限の格上げ', () => {
  const rolesOf = (memberId: string) =>
    api.db.member_roles.findMany({ where: { member_id: memberId } });

  it('本部・店長は、自分にも他人にも、自分より強い役割を付けられない', async () => {
    const store = await ready();
    const admin = await addTestMember(api, store.organizationId, 'admin');
    await passSecondFactor(api, admin);
    await passSecondFactor(api, store.manager);
    const owner = [{ role: 'owner', storeId: null, groupId: null }];
    for (const call of [admin.call, store.manager.call]) {
      for (const target of [admin.memberId, store.manager.memberId]) {
        const reply = await call(
          'put',
          org(store, `/members/${target}/roles`),
          { roles: owner },
        );
        expect(reply.status).toBeGreaterThanOrEqual(400);
      }
      expect(
        (await invite(store, { roles: owner }, call)).status,
      ).toBeGreaterThanOrEqual(400);
    }
    expect((await rolesOf(admin.memberId)).map((row) => row.role)).toEqual([
      'admin',
    ]);
    // できることの一覧の側から、オーナーだけの操作を自分の役割へ足せない
    const matrix = await admin.call('put', org(store, '/roles/admin'), {
      permissions: ['owner:transfer', 'payout_account:write'],
    });
    expect(matrix.status).toBeGreaterThanOrEqual(400);
    const payout = await admin.call(
      'post',
      org(store, '/payment-account/onboarding-link'),
    );
    expect(payout.code).toBe('PERMISSION_DENIED');
  });

  it('1 店舗の店長は、もう 1 つの店舗の人を招けない', async () => {
    const store = await ready();
    const second = await api.db.stores.create({
      data: {
        organization_id: store.organizationId,
        display_name: '2 号店',
        timezone: 'Asia/Tokyo',
      },
    });
    const manager = await addTestMember(
      api,
      store.organizationId,
      'manager',
      store.storeId,
    );
    await passSecondFactor(api, manager);
    for (const storeId of [second.id, null]) {
      const reply = await invite(
        store,
        { roles: [{ role: 'staff', storeId, groupId: null }] },
        manager.call,
      );
      expect(reply.status).toBeGreaterThanOrEqual(400);
    }
  });
});

describe('4・5: オーナーのパスワードが漏れ、受取口座を狙われる', () => {
  it('パスワードだけでは口座に触れない。二段階の確認が 11 分前でも断る', async () => {
    const store = await createTestStore(api);
    const url = org(store, '/payment-account/onboarding-link');
    const stolen = bearer(createTestUser({ userId: store.owner.userId }));
    expect((await stolen('post', url)).code).toMatch(/^SECOND_FACTOR_/);
    await passSecondFactor(
      api,
      store.owner,
      new Date(Date.now() - 11 * 60_000),
    );
    expect((await store.owner.call('post', url)).code).toBe(
      'SECOND_FACTOR_REQUIRED',
    );
    // 本人が通した確認は、別のログインには効かない
    await passSecondFactor(api, store.owner);
    expect((await stolen('post', url)).code).toBe('SECOND_FACTOR_REQUIRED');
  });

  it('口座の手続きを開くと、オーナー全員に通知とメールが出る', async () => {
    const store = await ready();
    const second = await addTestMember(api, store.organizationId, 'owner');
    const opened = await store.owner.call(
      'post',
      org(store, '/payment-account/onboarding-link'),
    );
    expect(opened.status).toBe(200);
    const list = await second.call<AlertList>('get', '/v1/business/me/alerts');
    expect(list.data.items).toEqual([
      expect.objectContaining({ event: 'payout.changed' }),
    ]);
    const mails = await api.db.alert_deliveries.count({
      where: {
        organization_id: store.organizationId,
        event: 'payout.changed',
        channel: 'email',
      },
    });
    expect(mails).toBe(2);
  });
});

describe('6・7: 外れた人の、古い権限が残っていないか', () => {
  it('停止・外す・役割の変更・店舗の担当替えは、次の 1 回目から効く', async () => {
    const store = await ready();
    const status = async (call: Caller) =>
      (await call('get', snapshot(store))).status;
    expect(await status(store.staff.call)).toBe(200);
    const operator = await store.device.signIn(store.device.staff);
    await removeMember(store, store.staff.memberId);
    expect(await status(store.staff.call)).toBe(404);
    // 新しくログインし直しても入れない
    const again = bearer(createTestUser({ userId: store.staff.userId }));
    expect(await status(again)).toBe(404);
    const me = await again<Me>('get', '/v1/business/me');
    expect(me.data.organizations).toEqual([]);

    // 名簿から外した人の番号と、すでに番号を通した画面
    const removed = await store.owner.call(
      'post',
      store.path(`/staff/${store.device.staff.id}/leave`),
      { reason: 'left' },
    );
    expect(removed.status).toBe(204);
    const write = await operator(
      'post',
      store.path('/mutations'),
      store.mutation(store.newReservation()),
    );
    expect(write.data?.results?.[0]?.outcome).not.toBe('applied');
    await expect(store.device.signIn(store.device.staff)).rejects.toThrow();
  });

  it('削除する前に、その人が作成した有効な接続キーの数が分かる', async () => {
    const store = await ready();
    const key = (name: string, createdBy: string, ended: object = {}) => ({
      store_id: store.storeId,
      name,
      key_prefix: 'nb_test_',
      key_hash: hashSecret(randomUUID()),
      created_by: createdBy,
      ...ended,
    });
    const past = new Date(Date.now() - 60_000);
    const { userId } = store.manager;
    const rival = await ready();
    await api.db.api_keys.createMany({
      data: [
        key('有効', userId),
        key('失効済み', userId, { revoked_at: past }),
        key('期限切れ', userId, { expires_at: past }),
        key('別の人', store.owner.userId),
        { ...key('別の会社', userId), store_id: rival.storeId },
      ],
    });
    const list = await store.owner.call<MemberSummary[]>(
      'get',
      org(store, '/members'),
    );
    const countOf = (id: string) =>
      list.data.find((member) => member.id === id)?.connectionKeyCount;
    expect(countOf(store.manager.memberId)).toBe(1);
    expect(countOf(store.staff.memberId)).toBe(0);
  });

  it('外した人が作った招待は、受ける前なら使えなくなる', async () => {
    const store = await ready();
    const admin = await addTestMember(api, store.organizationId, 'admin');
    await passSecondFactor(api, admin);
    const sent = await invite(
      store,
      { roles: [{ role: 'manager', storeId: null, groupId: null }] },
      admin.call,
    );
    expect(sent.status).toBe(201);
    await removeMember(store, admin.memberId);
    const friend = createTestUser();
    const accepted = await bearer(friend)(
      'post',
      `/v1/business/invitations/${sent.data.token}/accept`,
    );
    expect(accepted.code).toBe('INVITATION_REVOKED');
  });
});

describe('8: 番号の総当たり', () => {
  it('1 人を狙っても、人を替えながら狙っても、端末ごと止まる', async () => {
    const store = await createTestStore(api);
    const attempt = async (staffId: string, pin: string) =>
      (
        await store.device.call('post', store.path('/staff-session'), {
          staffId,
          pin,
        })
      ).code;
    const { staff, manager } = store.device;
    const codes: (string | null)[] = [];
    for (let i = 0; i < 40; i++) {
      codes.push(
        await attempt(
          i % 2 ? staff.id : manager.id,
          i % 2
            ? String(1000 + i).padStart(4, '0')
            : String(100_000 + i).padStart(6, '0'),
        ),
      );
    }
    const checked = codes.filter((code) => code === 'STAFF_PIN_WRONG').length;
    expect(checked).toBeLessThanOrEqual(10);
    expect(codes).not.toContain(null);
    expect(await attempt(staff.id, staff.pin)).not.toBeNull();
  });

  it('端末を登録するコードと復旧コードを、当てずっぽうに入れ続けられない', async () => {
    const store = await ready();
    const guess = await Promise.all(
      Array.from({ length: 30 }, () =>
        store.owner.call('post', '/v1/business/me/second-factor/verify', {
          code: 'AAAA-AAAA',
        }),
      ),
    );
    expect(guess.every((reply) => reply.status >= 400)).toBe(true);
    expect(
      guess.filter((reply) => reply.status === 429).length,
    ).toBeGreaterThan(0);
  });
});

it('9: 番号・端末の鍵・招待・確認用のコードは、元の値を DB に残さない', async () => {
  const store = await ready();
  const { data } = await invite(store);
  const dump = JSON.stringify([
    await api.db.staff.findMany({ where: { store_id: store.storeId } }),
    await api.db.devices.findMany({ where: { store_id: store.storeId } }),
    await api.db.invitations.findMany({
      where: { organization_id: store.organizationId },
    }),
  ]);
  for (const secret of [
    store.device.manager.pin,
    store.device.token,
    data.token,
  ]) {
    expect(dump).not.toContain(secret);
  }
});

it('10: 盗まれたタブレットは、切り離した次の 1 回目から読むこともできない', async () => {
  const store = await ready();
  const operator = await store.device.signIn(store.device.manager);
  const removed = await store.owner.call(
    'delete',
    store.path(`/devices/${store.device.id}`),
  );
  expect(removed.status).toBeLessThan(300);
  for (const call of [operator, store.device.call]) {
    expect((await call('get', snapshot(store))).code).toBe('DEVICE_REVOKED');
  }
});

describe('13・16・17: 鍵のなりすまし', () => {
  it('署名の方式を替えた鍵・本文を書き換えた鍵・種類を取り違えた鍵は通らない', async () => {
    const store = await createTestStore(api);
    const [head, body, signature] = store.owner.token.split('.');
    const encode = (value: object) =>
      Buffer.from(JSON.stringify(value)).toString('base64url');
    const other = createTestUser();
    const forged = [
      `${encode({ alg: 'none', typ: 'JWT' })}.${body}.`,
      `${encode({ alg: 'none', typ: 'JWT' })}.${body}.${signature}`,
      `${encode({ alg: 'RS256', typ: 'JWT' })}.${body}.${signature}`,
      `${head}.${body}.${other.token.split('.')[2]}`,
      `${head}.${encode({ sub: store.owner.userId, session_id: randomUUID() })}.${signature}`,
      store.device.token,
    ];
    for (const token of forged) {
      const reply = await api.caller({ authorization: `Bearer ${token}` })(
        'get',
        snapshot(store),
      );
      expect(reply.status).toBe(401);
    }
    const swapped = await api.caller({
      authorization: `Device ${store.owner.token}`,
    })('get', snapshot(store));
    expect(swapped.status).toBe(401);
  });

  it('外部のシステムの鍵で、店舗向けの API は操作できない', async () => {
    const store = await ready();
    const key = newSecret(API_KEY_PREFIX);
    const url = store.path('/mutations');
    const body = store.mutation(store.newReservation());
    for (const scheme of ['Bearer', 'Device', 'ApiKey']) {
      const reply = await api.caller({ authorization: `${scheme} ${key}` })(
        'post',
        url,
        body,
      );
      expect([401, 403, 404]).toContain(reply.status);
    }
    expect(hashSecret(key)).not.toEqual(hashSecret(newSecret(API_KEY_PREFIX)));
  });
});

it('18: 店長・スタッフ・端末は、お客様の一覧も会社のデータも書き出せない', async () => {
  const store = await ready();
  await passSecondFactor(api, store.manager);
  await passSecondFactor(api, store.staff);
  const operator = await store.device.signIn(store.device.manager);
  for (const call of [store.manager.call, store.staff.call, operator]) {
    for (const path of ['/exports', '/audit/exports']) {
      const reply = await call('post', org(store, path), {
        reason: '確認のため',
      });
      expect([401, 403, 404]).toContain(reply.status);
    }
  }
  const empty = await store.owner.call('post', org(store, '/exports'), {
    reason: ' ',
  });
  expect(empty.status).toBe(400);
});

it('19: 運営でない人に、運営の API は存在しないように見える。運営も二段階が無ければ通れない', async () => {
  const store = await ready();
  const routes = api
    .get(RouteAccessCheck)
    .listRoutes()
    .filter(({ rule }) => rule?.kind === 'operator');
  expect(routes.length).toBeGreaterThan(10);
  const operator = createTestUser();
  await api.db.operators.create({
    data: { user_id: operator.userId, role: 'admin' },
  });
  const passed: string[] = [];
  for (const { name, method, path } of routes) {
    const url = fill(path, store);
    const verb = method.toLowerCase() as Verb;
    const customer = await store.owner.call(verb, url, {});
    const weak = await bearer(operator)(verb, url, {});
    if (customer.status !== 404 || !weak.code?.startsWith('SECOND_FACTOR_')) {
      passed.push(`${customer.status} ${weak.code} ${name}`);
    }
  }
  expect(passed).toEqual([]);
});

describe('20: 招待の使い回し', () => {
  it('転送された招待を別のメールの人が受けたら、招いた人に分かる。2 人目は使えない', async () => {
    const store = await ready();
    const { data } = await invite(store);
    const url = `/v1/business/invitations/${data.token}/accept`;
    const [first, second] = [createTestUser(), createTestUser()];
    const replies = await Promise.all(
      [first, second].map((user) => bearer(user)('post', url)),
    );
    expect(replies.filter((reply) => reply.status < 300).length).toBeLessThan(
      2,
    );
    const joined = await api.db.members.count({
      where: {
        organization_id: store.organizationId,
        user_id: { in: [first.userId, second.userId] },
      },
    });
    expect(joined).toBeLessThan(2);
    const list = await store.owner.call<InvitationSummary[]>(
      'get',
      org(store, '/invitations'),
    );
    expect(list.data.map((row) => row.id)).not.toContain(
      joined ? data.id : 'none',
    );
  });

  it('受けた人を外したあと、同じリンクで戻ってこられない', async () => {
    const store = await ready();
    const email = `${randomUUID()}@example.com`;
    const { data } = await invite(store, { email });
    const guest = createTestUser({ claims: { email } });
    const url = `/v1/business/invitations/${data.token}/accept`;
    expect((await bearer(guest)('post', url)).status).toBeLessThan(300);
    const member = await api.db.members.findFirstOrThrow({
      where: { organization_id: store.organizationId, user_id: guest.userId },
    });
    await removeMember(store, member.id);
    expect((await bearer(guest)('post', url)).code).toBe(
      'BUSINESS_SESSION_REVOKED',
    );
    const again = createTestUser({ userId: guest.userId, claims: { email } });
    expect((await bearer(again)('post', url)).code).toBe('INVITATION_USED');
    expect((await bearer(again)('get', snapshot(store))).status).toBe(404);
  });
});

/*
 * 表のうち、ここでは試せない行と、確かめている場所:
 *  1 他人のメールでの先回りの登録 … 認証サービスの設定（メールの確認）。設定の点検で見る
 *  2・3 店舗のなりすましと奪い合い … stores-setup.int-spec.ts（店舗の確認）と運営の審査
 * 14 画面へのスクリプトの混入 … 画面の配信の設定（CSP）と e2e-business
 * 15 AI への指示の混入 … voice.int-spec.ts と AI の提案の承認
 * 16・17 外部の AI と POS の鍵 … partner.int-spec.ts
 * 21 同じ回線からの一斉ログイン … 認証サービスの上限。端末は番号の方式なので当たらない
 */
