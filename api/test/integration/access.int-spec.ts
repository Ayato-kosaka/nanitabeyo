import { randomUUID } from 'node:crypto';
import { Controller, Get } from '@nestjs/common';
import type {
  Me,
  StaffSessionResult,
  StepUpResult,
} from '@shared/contracts/identity';
import type { MutationsResult } from '@shared/contracts/ledger';
import {
  CurrentActor,
  type ActorContext,
  RequireBusinessLogin,
  RequireBusinessPermission,
  RequireFeature,
  RequireOperator,
} from '../../src/core/business';
import {
  API_KEY_PREFIX,
  hashSecret,
  newSecret,
} from '../../src/core/business/secrets';
import { stepUpHash } from '../../src/core/business/business-access.guard';
import { RemoteConfigService } from '../../src/core/remote-config/remote-config.service';
import { startTestApi, type Caller, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  addTestMember,
  createTestStore,
  DATE,
  passSecondFactor,
  type TestStore,
} from './support/store';

/** 門番だけを確かめるための口。本物の口が増えても、ここの確かめは変わらない */
@Controller('v1/business')
class GateController {
  @Get('stores/:storeId/gate/erase')
  @RequireBusinessPermission('payout_account:write')
  erase() {
    return { ok: true };
  }
  @Get('stores/:storeId/gate/pos')
  @RequireBusinessPermission('reservation:read', { allow: ['api_key'] })
  pos(@CurrentActor() actor: ActorContext) {
    return actor;
  }
  @Get('stores/:storeId/gate/verified')
  @RequireBusinessPermission('reservation:read', { verifiedStoreOnly: true })
  verified() {
    return { ok: true };
  }
  @Get('stores/:storeId/gate/trial')
  @RequireBusinessPermission('reservation:read')
  @RequireFeature('voice_trial')
  trial() {
    return { ok: true };
  }
  @Get('stores/:storeId/gate/block')
  @RequireBusinessPermission('guest:block')
  block() {
    return { ok: true };
  }
  @Get('gate/ops')
  @RequireOperator()
  ops() {
    return { ok: true };
  }
  @Get('gate/user-trial')
  @RequireBusinessLogin()
  @RequireFeature('voice_trial')
  userTrial() {
    return { ok: true };
  }
}

let api: TestApi;
let store: TestStore;
beforeAll(async () => {
  api = await startTestApi({ controllers: [GateController] });
});
afterAll(() => api?.close());
beforeEach(async () => {
  store = await createTestStore(api);
});

const get = async (call: Caller, path: string) => {
  const { status, code } = await call('get', path);
  return code ? `${status} ${code}` : String(status);
};
const snapshotOf = (target: TestStore) => target.path(`/snapshot?date=${DATE}`);

describe('鍵', () => {
  it('鍵が無い・壊れた鍵・署名の違う鍵・匿名・期限切れ・終わったログインを断る', async () => {
    const path = snapshotOf(store);
    const bearer = (token: string) =>
      api.caller({ authorization: `Bearer ${token}` });
    expect(await get(api.caller(), path)).toBe('401 UNAUTHENTICATED');
    expect(await get(bearer('x.y.z'), path)).toBe('401 UNAUTHENTICATED');
    const forged = `${store.owner.token.slice(0, -3)}AAA`;
    expect(await get(bearer(forged), path)).toBe('401 UNAUTHENTICATED');
    const { userId } = store.owner;
    expect(
      await get(bearer(createTestUser({ userId, hours: -1 }).token), path),
    ).toBe('401 UNAUTHENTICATED');
    expect(
      await get(
        bearer(createTestUser({ userId, isAnonymous: true }).token),
        path,
      ),
    ).toBe('403 BUSINESS_ANONYMOUS_NOT_ALLOWED');
    // 外部アプリ（OAuth）に渡した鍵は、本人のログインの代わりにならない
    expect(
      await get(
        bearer(createTestUser({ userId, claims: { client_id: 'x' } }).token),
        path,
      ),
    ).toBe('401 UNAUTHENTICATED');

    expect(await get(store.owner.call, path)).toBe('200');
    const ended = await store.owner.call('delete', '/v1/business/me/sessions');
    expect(ended.status).toBe(204);
    // 止められたログインと、使わずに切れたログインを分ける（止められた端末は、保存した台帳を消す）
    expect(await get(store.owner.call, path)).toBe(
      '401 BUSINESS_SESSION_REVOKED',
    );
    expect(await get(store.manager.call, path)).toBe('200');
    await api.db.member_sessions.updateMany({
      where: { user_id: store.manager.userId },
      data: { last_seen_at: new Date(Date.now() - 15 * 86_400_000) },
    });
    expect(await get(store.manager.call, path)).toBe(
      '401 BUSINESS_SESSION_EXPIRED',
    );
  });
});

describe('店と権限', () => {
  it('ほかの事業者の店・無い店・形の違う ID は、どれも同じ 404', async () => {
    const other = await createTestStore(api);
    for (const id of [other.storeId, randomUUID(), 'abc', '%00']) {
      expect(
        await get(
          store.owner.call,
          `/v1/business/stores/${id}/snapshot?date=${DATE}`,
        ),
      ).toBe('404 STORE_NOT_FOUND');
    }
  });

  it('同じ事業者でも、担当でない店は 404。店のまとまりで担当にすれば見える', async () => {
    const second = randomUUID();
    await api.db.stores.create({
      data: {
        id: second,
        organization_id: store.organizationId,
        display_name: '2 号店',
        store_settings: { create: {} },
        store_sync: { create: {} },
      },
    });
    const path = `/v1/business/stores/${second}/snapshot?date=${DATE}`;
    const local = await addTestMember(
      api,
      store.organizationId,
      'manager',
      store.storeId,
    );
    expect(await get(local.call, snapshotOf(store))).toBe('200');
    expect(await get(local.call, path)).toBe('404 STORE_NOT_FOUND');

    await api.db.store_groups.create({
      data: {
        organization_id: store.organizationId,
        name: '東エリア',
        store_group_members: { create: { store_id: second } },
        member_roles: { create: { member_id: local.memberId, role: 'viewer' } },
      },
    });
    expect(await get(local.call, path)).toBe('200');
  });

  it('役割に無い権限は 403 で、断ったことが監査に残る。台帳の操作は 1 件ずつ見る', async () => {
    // 続けて押しても、同時に押しても、監査に残るのは 1 分に 1 行
    const press = () => get(store.viewer.call, store.path('/staff'));
    const refused = [
      await press(),
      ...(await Promise.all(Array.from({ length: 8 }, press))),
    ];
    expect(new Set(refused)).toEqual(new Set(['403 PERMISSION_DENIED']));
    const denied = await api.db.audit_logs.findMany({
      where: { store_id: store.storeId, result: 'denied' },
    });
    expect(denied).toEqual([
      expect.objectContaining({
        actor_id: store.viewer.memberId,
        target_id: 'staff:write',
        session_ref: store.viewer.sessionId,
      }),
    ]);
    const reply = await store.viewer.call<MutationsResult>(
      'post',
      store.path('/mutations'),
      store.mutation(store.newReservation()),
    );
    expect(reply.data.results[0]).toMatchObject({
      outcome: 'rejected',
      code: 'forbidden',
    });
    expect(
      await api.db.reservations.count({ where: { store_id: store.storeId } }),
    ).toBe(0);
    // 権限で断ったことは台帳の記録に残さない。権限が付いてから同じ鍵で送り直せば通る
    expect(
      await api.db.client_mutations.count({
        where: { store_id: store.storeId },
      }),
    ).toBe(0);
  });

  it('事業者ごとの上書きが、次の 1 回目から効く', async () => {
    const { mutations } = store.mutation({ type: 'day.freeze' });
    const send = async () =>
      (
        await store.staff.call<MutationsResult>(
          'post',
          store.path('/mutations'),
          {
            mutations,
          },
        )
      ).data.results[0].outcome;
    expect(await send()).toBe('rejected');
    await api.db.role_permission_overrides.create({
      data: {
        organization_id: store.organizationId,
        role: 'staff',
        permission: 'seating:freeze',
        allowed: true,
        updated_by: store.owner.userId,
      },
    });
    expect(await send()).toBe('applied');
  });

  it('止めた人・やめた人は次の 1 回目から入れない。止めた事業者は全員が入れない', async () => {
    await api.db.members.update({
      where: { id: store.staff.memberId },
      data: { status: 'suspended' },
    });
    expect(await get(store.staff.call, snapshotOf(store))).toBe(
      '404 STORE_NOT_FOUND',
    );
    await api.db.organizations.update({
      where: { id: store.organizationId },
      data: { status: 'suspended' },
    });
    expect(await get(store.owner.call, snapshotOf(store))).toBe(
      '403 ORGANIZATION_SUSPENDED',
    );
  });

  it('閉店した店は読めるが書けない', async () => {
    await api.db.stores.update({
      where: { id: store.storeId },
      data: { status: 'closed', closed_at: new Date() },
    });
    expect(await get(store.staff.call, snapshotOf(store))).toBe('200');
    const reply = await store.staff.call(
      'post',
      store.path('/mutations'),
      store.mutation(store.newReservation()),
    );
    expect([reply.status, reply.code]).toEqual([409, 'STORE_CLOSED']);
  });

  it('二段階: 登録していない・確認が古い（口座は 10 分）・確認したばかり', async () => {
    const path = store.path('/gate/erase');
    expect(await get(store.manager.call, path)).toBe('403 PERMISSION_DENIED');
    expect(await get(store.owner.call, path)).toBe(
      '409 SECOND_FACTOR_SETUP_REQUIRED',
    );
    await passSecondFactor(
      api,
      store.owner,
      new Date(Date.now() - 11 * 60_000),
    );
    expect(await get(store.owner.call, path)).toBe(
      '403 SECOND_FACTOR_REQUIRED',
    );
    await passSecondFactor(api, store.owner);
    expect(await get(store.owner.call, path)).toBe('200');
  });

  it('店舗認証の済んだ店だけの口・機能フラグ・運営', async () => {
    expect(await get(store.owner.call, store.path('/gate/verified'))).toBe(
      '409 STORE_NOT_VERIFIED',
    );
    const demo = await createTestStore(api, { isDemo: true });
    expect(await get(demo.owner.call, demo.path('/gate/verified'))).toBe('200');

    const flag = 'voice_trial';
    expect(await get(store.owner.call, store.path('/gate/trial'))).toBe(
      '404 NOT_FOUND',
    );
    await api.db.feature_flags.create({
      data: { flag, user_id: store.owner.userId, enabled: true },
    });
    expect(await get(store.owner.call, store.path('/gate/trial'))).toBe('200');
    expect(await get(store.owner.call, '/v1/business/gate/user-trial')).toBe(
      '200',
    );
    expect(await get(store.staff.call, store.path('/gate/trial'))).toBe(
      '404 NOT_FOUND',
    );

    const ops = '/v1/business/gate/ops';
    expect(await get(store.owner.call, ops)).toBe('404 NOT_FOUND');
    await api.db.operators.create({
      data: { user_id: store.owner.userId, role: 'support' },
    });
    expect(await get(store.owner.call, ops)).toBe(
      '409 SECOND_FACTOR_SETUP_REQUIRED',
    );
    await passSecondFactor(api, store.owner);
    expect(await get(store.owner.call, ops)).toBe('200');
  });

  it('外部のシステムの鍵は、許した口・許した範囲・自分の店だけ', async () => {
    const key = newSecret(API_KEY_PREFIX);
    await api.db.api_keys.create({
      data: {
        store_id: store.storeId,
        name: 'レジ',
        key_hash: hashSecret(key),
        key_prefix: key.slice(0, 8),
        scopes: ['reservations:read'],
        created_by: store.owner.userId,
      },
    });
    const call = api.caller({ authorization: `Bearer ${key}` });
    const reply = await call('get', store.path('/gate/pos'));
    expect(reply).toMatchObject({
      status: 200,
      data: { kind: 'api_key', name: 'レジ' },
    });
    // 画面の口は、鍵の範囲に入っていても通さない
    expect(await get(call, snapshotOf(store))).toBe('401 UNAUTHENTICATED');
    const other = await createTestStore(api);
    expect(await get(call, other.path('/gate/pos'))).toBe(
      '404 STORE_NOT_FOUND',
    );
    await api.db.api_keys.updateMany({
      where: { store_id: store.storeId },
      data: { revoked_at: new Date() },
    });
    expect(await get(call, store.path('/gate/pos'))).toBe(
      '401 UNAUTHENTICATED',
    );
  });
});

describe('共用端末', () => {
  const send = async (
    call: Caller,
    extra?: Parameters<TestStore['mutation']>[1],
  ) => {
    const command = store.newReservation();
    const reply = await call<MutationsResult>(
      'post',
      store.path('/mutations'),
      store.mutation(command, extra),
    );
    return { reply, reservationId: command.id };
  };
  const eventOf = (reservationId: string) =>
    api.db.reservation_events.findFirstOrThrow({
      where: { reservation_id: reservationId },
    });

  it('PIN を入れるまでは見るだけ。入れたら、その人の名前で残る', async () => {
    expect(await get(store.device.call, snapshotOf(store))).toBe('200');
    const refused = await send(store.device.call);
    expect([refused.reply.status, refused.reply.code]).toEqual([
      401,
      'STAFF_PIN_REQUIRED',
    ]);
    const operator = await store.device.signIn(store.device.staff);
    const { reply, reservationId } = await send(operator);
    expect(reply.data.results[0].outcome).toBe('applied');
    expect(await eventOf(reservationId)).toMatchObject({
      actor_kind: 'staff',
      actor_id: store.device.staff.id,
      actor_name: 'ホール',
      device_id: store.device.id,
    });
  });

  it('PIN の印は、ほかの端末・ほかの店では効かない', async () => {
    const reply = await store.device.call<StaffSessionResult>(
      'post',
      store.path('/staff-session'),
      { staffId: store.device.staff.id, pin: store.device.staff.pin },
    );
    expect(reply.data.member).toMatchObject({ name: 'ホール', pinLength: 4 });
    const other = await createTestStore(api);
    const stolen = api.caller({
      authorization: `Device ${other.device.token}`,
      'x-staff-session': reply.data.token,
    });
    const answer = await stolen(
      'post',
      other.path('/mutations'),
      other.mutation(other.newReservation()),
    );
    expect(answer.code).toBe('STAFF_PIN_REQUIRED');
    expect(await get(store.device.call, snapshotOf(other))).toBe(
      '404 STORE_NOT_FOUND',
    );
  });

  it('PIN を同時に 12 回まちがえても、照合されるのは 5 回まで。正しい PIN も一時止まる', async () => {
    const attempt = async (pin: string) =>
      (
        await store.device.call('post', store.path('/staff-session'), {
          staffId: store.device.staff.id,
          pin,
        })
      ).code;
    const codes = await Promise.all(
      Array.from({ length: 12 }, () => attempt('0000')),
    );
    expect(
      codes.filter((code) => code === 'STAFF_PIN_WRONG').length,
    ).toBeLessThanOrEqual(5);
    expect(await attempt(store.device.staff.pin)).not.toBeNull();
  });

  it('外した端末は 401 DEVICE_REVOKED', async () => {
    expect(
      (
        await store.manager.call(
          'delete',
          store.path(`/devices/${store.device.id}`),
        )
      ).status,
    ).toBe(204);
    expect(await get(store.device.call, snapshotOf(store))).toBe(
      '401 DEVICE_REVOKED',
    );
  });

  it('切れている間に押された操作: PIN の記録があればその人、無ければ端末の名前と申告の名前', async () => {
    const { staff, manager } = store.device;
    const claim = (person: { id: string; name: string }) => ({
      kind: 'staff',
      id: person.id,
      name: 'うその名前',
    });
    await store.device.signIn(staff);
    await api.db.staff_sessions.updateMany({
      where: { staff_id: staff.id },
      data: { started_at: new Date(Date.now() - 3600_000) },
    });
    const occurredMs = Date.now() - 10 * 60_000;
    // 送るときには店長が PIN を入れている
    const now = await store.device.signIn(manager);
    await api.db.staff_sessions.updateMany({
      where: { staff_id: staff.id },
      data: { ended_at: new Date(Date.now() - 5 * 60_000) },
    });
    const known = await send(now, { occurredMs, actor: claim(staff) });
    expect(known.reply.data.results[0].outcome).toBe('applied');
    expect(await eventOf(known.reservationId)).toMatchObject({
      actor_id: staff.id,
      actor_name: 'ホール',
      occurred_at: new Date(occurredMs),
    });
    const unknown = await send(now, {
      occurredMs: Date.now() - 2 * 60_000,
      actor: claim(staff),
    });
    expect(await eventOf(unknown.reservationId)).toMatchObject({
      actor_id: null,
      actor_name: 'レジ横の端末 / ホール',
      device_id: store.device.id,
    });
  });
});

describe('店長の «この 1 回だけ»', () => {
  const freeze = () => store.mutation({ type: 'day.freeze' });
  const approve = async (body: object, permission: string, pin?: string) =>
    (await store.device.signIn(store.device.staff))<StepUpResult>(
      'post',
      store.path('/step-up'),
      {
        staffId: store.device.manager.id,
        pin: pin ?? store.device.manager.pin,
        permission,
        method: 'POST',
        path: store.path('/mutations'),
        body,
      },
    );
  const send = async (body: object, token?: string) => {
    const staff = await store.device.signIn(
      store.device.staff,
      token ? { 'x-step-up': token } : {},
    );
    const reply = await staff<MutationsResult>(
      'post',
      store.path('/mutations'),
      body,
    );
    return reply.data.results[0].code;
  };

  it('許した中身だけに効き、送り直しは通り、操作者は替わらない', async () => {
    const body = freeze();
    expect(await send(body)).toBe('forbidden');
    const { data } = await approve(body, 'seating:freeze');
    expect(await send(freeze(), data.token)).toBe('forbidden');
    expect(await send(body, data.token)).toBe('ok');
    expect(await send(body, data.token)).toBe('ok');
    const events = await api.db.reservation_events.findMany({
      where: { store_id: store.storeId },
    });
    expect(events).toHaveLength(1);
    expect(events[0].actor_name).toBe('ホール');
    expect(
      await api.db.audit_logs.findFirst({
        where: { store_id: store.storeId, action: 'step_up.approved' },
      }),
    ).toMatchObject({
      actor_id: store.device.manager.id,
      device_id: store.device.id,
      detail: { permission: 'seating:freeze' },
    });
  });

  it('普通の口では 1 回しか使えない', async () => {
    const operator = await store.device.signIn(store.device.staff);
    const path = store.path('/gate/block');
    expect(await get(store.device.call, path)).toBe('401 STAFF_PIN_REQUIRED');
    expect(await get(operator, path)).toBe('403 STEP_UP_REQUIRED');
    const { token_hash } = await api.db.step_up_approvals.create({
      data: {
        store_id: store.storeId,
        approver_staff_id: store.device.manager.id,
        permission: 'guest:block',
        target_type: 'request',
        target_id: `GET ${path}`,
        body_hash: stepUpHash('GET', path, undefined),
        token_hash: hashSecret('nbu_test'),
        expires_at: new Date(Date.now() + 60_000),
      },
    });
    expect(token_hash).toHaveLength(64);
    const allowed = await store.device.signIn(store.device.staff, {
      'x-step-up': 'nbu_test',
    });
    expect(await get(allowed, path)).toBe('200');
    expect(await get(allowed, path)).toBe('403 STEP_UP_REQUIRED');
  });

  it('スタッフの PIN・まちがった PIN・端末ではできない操作では許せない', async () => {
    const body = freeze();
    const { id: staffId, pin } = store.device.staff;
    const operator = await store.device.signIn(store.device.staff);
    const byStaff = await operator('post', store.path('/step-up'), {
      staffId,
      pin,
      permission: 'seating:freeze',
      method: 'POST',
      path: store.path('/mutations'),
      body,
    });
    expect(byStaff.code).toBe('PERMISSION_DENIED');
    expect((await approve(body, 'seating:freeze', '000000')).code).toBe(
      'STAFF_PIN_WRONG',
    );
    expect((await approve(body, 'payout_account:write')).code).toBe(
      'STEP_UP_NOT_APPLICABLE',
    );
  });
});

describe('自分の一覧', () => {
  it('人には全部の店、端末にはその店だけ', async () => {
    const me = await store.manager.call<Me>('get', '/v1/business/me');
    expect(me.data).toMatchObject({
      isOperator: false,
      secondFactor: { isEnrolled: false },
    });
    expect(me.data.stores).toEqual([
      expect.objectContaining({
        id: store.storeId,
        name: 'テスト食堂',
        role: 'manager',
      }),
    ]);
    expect(me.data.stores[0].permissions).toContain('reservation:write');
    const device = await store.device.call<Me>('get', '/v1/business/me');
    expect(device.data.user.name).toBe('レジ横の端末');
    expect(device.data.stores).toHaveLength(1);
    const stranger = createTestUser();
    const none = await api.caller({
      authorization: `Bearer ${stranger.token}`,
    })<Me>('get', '/v1/business/me');
    expect(none).toMatchObject({ status: 200, data: { stores: [] } });
  });
});

describe('メンテナンス', () => {
  it('店向けの鍵を立てると、店向けの口だけが 503 になる', async () => {
    const settings = api.get(RemoteConfigService);
    // 設定が読めないと門番は «通す» に倒れ、何も確かめないまま緑になる
    await expect(
      settings.getRemoteConfigValue('is_business_maintenance'),
    ).resolves.toBe('false');

    const read = settings.getRemoteConfigValue.bind(settings);
    const spy = jest
      .spyOn(settings, 'getRemoteConfigValue')
      .mockImplementation(async (key) =>
        key === 'is_business_maintenance' ? 'true' : read(key),
      );
    try {
      await expect(
        store.owner.call('get', '/v1/business/me'),
      ).resolves.toMatchObject({ status: 503, code: 'SERVICE_MAINTENANCE' });
      const consumer = await api.caller()('get', '/health');
      expect(consumer.status).not.toBe(503);
    } finally {
      spy.mockRestore();
    }
  });
});
