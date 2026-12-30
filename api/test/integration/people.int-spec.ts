import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import type { AuditExport, AuditLogEntry } from '@shared/contracts/audit';
import type { Page } from '@shared/contracts/common';
import type {
  InvitationAccepted,
  InvitationPreview,
  InvitationSent,
  InvitationSummary,
  LoginSession,
  Me,
  MemberSummary,
  OrganizationSecurity,
  RoleSummary,
  StaffMember,
  StaffSummary,
  StoreGroupSummary,
  StoreToday,
} from '@shared/contracts/identity';
import {
  MessageRefused,
  MessageSender,
  type PracticeSender,
  SendFailed,
} from '../../src/v1/business/messaging/message-sender';
import { startTestApi, type Caller, type TestApi } from './support/api';
import { createTestUser, type TestUser } from './support/auth';
import {
  addTestMember,
  createTestStore,
  passSecondFactor,
  type TestStore,
} from './support/store';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
afterEach(() => jest.restoreAllMocks());

const org = (store: TestStore, rest: string) =>
  `/v1/business/organizations/${store.organizationId}${rest}`;
const login = (): TestUser & { call: Caller } => {
  const user = createTestUser();
  return {
    ...user,
    call: api.caller({ authorization: `Bearer ${user.token}` }),
  };
};
/** 二段階を通したオーナーのいる店 */
const ready = async () => {
  const store = await createTestStore(api);
  await passSecondFactor(api, store.owner);
  return store;
};
const wholeCompany = (role: string) => ({ role, storeId: null, groupId: null });
const invite = (
  store: TestStore,
  extra: Record<string, unknown> = {},
  call: Caller = store.owner.call,
) =>
  call<InvitationSent>('post', org(store, '/invitations'), {
    name: '新しい人',
    email: `${randomUUID()}@example.com`,
    roles: [wholeCompany('staff')],
    ...extra,
  });
const members = async (store: TestStore, call = store.owner.call) =>
  (await call<MemberSummary[]>('get', org(store, '/members'))).data;
const actionsOf = async (store: TestStore) =>
  (
    await api.db.audit_logs.findMany({
      where: { organization_id: store.organizationId, result: 'ok' },
      orderBy: { id: 'asc' },
      select: { action: true },
    })
  ).map((row) => row.action);

describe('招待', () => {
  it('招く → 中身を見る → 受ける → 店に入れる。合言葉は控えず、2 回目に押しても同じ結果', async () => {
    const store = await ready();
    const guest = login();
    const sent = await invite(store, {
      email: guest.email.toUpperCase(),
      roles: [{ role: 'staff', storeId: store.storeId, groupId: null }],
    });
    // 送信の設定が無い環境では送信せず、リンクを残す記録も作らない
    expect(sent).toMatchObject({ status: 201, data: { delivery: 'practice' } });
    const box = api.get<PracticeSender>(MessageSender);
    expect(box.read(store.organizationId)).toEqual([]);
    const row = await api.db.invitations.findUniqueOrThrow({
      where: { id: sent.data.id },
    });
    expect(JSON.stringify(row)).not.toContain(sent.data.token);

    const url = `/v1/business/invitations/${sent.data.token}`;
    const preview = await api.caller()<InvitationPreview>('get', url);
    expect(preview.data).toMatchObject({
      organizationName: 'テスト',
      inviterName: 'ownerの人',
      roles: [{ role: 'staff', scopeName: 'テスト食堂' }],
    });
    // ログインの前に、宛先のメールの全部は見せない
    expect(JSON.stringify(preview.body)).not.toContain(guest.email);

    expect((await api.caller()('post', `${url}/accept`)).status).toBe(401);
    const accept = () =>
      guest.call<InvitationAccepted>('post', `${url}/accept`);
    const replies = await Promise.all([accept(), accept(), accept()]);
    for (const reply of replies) {
      expect(reply).toMatchObject({
        status: 200,
        data: { organizationId: store.organizationId, storeId: store.storeId },
      });
    }
    const me = await guest.call<Me>('get', '/v1/business/me');
    expect(me.data.stores).toEqual([
      expect.objectContaining({ id: store.storeId, role: 'staff' }),
    ]);
    expect((await login().call('post', `${url}/accept`)).code).toBe(
      'INVITATION_USED',
    );
    expect(await actionsOf(store)).toEqual([
      'invitation.created',
      'invitation.accepted',
    ]);
  });

  it('#2267 招待メールを送信する。再発行でも、新しいリンクを送信する', async () => {
    const store = await ready();
    const sender = api.get(MessageSender);
    jest.spyOn(sender, 'isPracticeTo').mockReturnValue(false);
    const send = jest
      .spyOn(sender, 'send')
      .mockResolvedValue({ providerId: 'sent' });
    const made = await invite(store, { email: 'new@example.com' });
    expect(made.data.delivery).toBe('sent');
    const again = await store.owner.call<InvitationSent>(
      'post',
      org(store, `/invitations/${made.data.id}/resend`),
    );
    expect(again.data.delivery).toBe('sent');
    const mails = send.mock.calls.map(([mail]) => mail);
    expect(mails).toHaveLength(2);
    expect(mails[0]).toMatchObject({
      channel: 'email',
      to: 'new@example.com',
      subject: '「テスト」のメンバーに招待されました',
    });
    expect(mails[0].body).toContain('ownerの人さん');
    expect(mails[0].body).toContain(`/invite/${made.data.token}`);
    expect(mails[1].body).toContain(`/invite/${again.data.token}`);
    // 送信サービスは同じ番号の 2 回目を送信しないため、再発行では番号を変える
    expect(mails[1].id).not.toBe(mails[0].id);
  });

  it('#2267 招待メールを送信できなくても招待は成立し、送信できなかったことを返す', async () => {
    const store = await ready();
    const sender = api.get(MessageSender);
    jest.spyOn(sender, 'isPracticeTo').mockReturnValue(false);
    const log = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    for (const error of [
      new MessageRefused('address_unknown'),
      new SendFailed('timeout'),
    ]) {
      jest.spyOn(sender, 'send').mockRejectedValueOnce(error);
      const sent = await invite(store);
      expect(sent).toMatchObject({ status: 201, data: { delivery: 'failed' } });
      const preview = await api.caller()(
        'get',
        `/v1/business/invitations/${sent.data.token}`,
      );
      expect(preview.status).toBe(200);
      expect(JSON.stringify(log.mock.calls)).not.toContain(sent.data.token);
    }
  });

  it('使えない理由を分けて返す: 無い・取り消し・期限切れ', async () => {
    const store = await ready();
    const guest = login();
    const open = async (token: string) => [
      (await api.caller()('get', `/v1/business/invitations/${token}`)).code,
      (await guest.call('post', `/v1/business/invitations/${token}/accept`))
        .code,
    ];
    expect(await open('nbi_nothing')).toEqual(
      Array(2).fill('INVITATION_NOT_FOUND'),
    );
    const revoked = (await invite(store)).data;
    expect(
      (
        await store.owner.call(
          'delete',
          org(store, `/invitations/${revoked.id}`),
        )
      ).status,
    ).toBe(204);
    expect(await open(revoked.token)).toEqual(
      Array(2).fill('INVITATION_REVOKED'),
    );
    const old = (await invite(store)).data;
    await api.db.invitations.update({
      where: { id: old.id },
      data: { expires_at: new Date(Date.now() - 1000) },
    });
    expect(await open(old.token)).toEqual(Array(2).fill('INVITATION_EXPIRED'));
    const list = await store.owner.call<InvitationSummary[]>(
      'get',
      org(store, '/invitations'),
    );
    expect(list.data.map(({ id, status }) => [id, status])).toEqual([
      [old.id, 'expired'],
    ]);
  });

  it('送り直すと前のリンクは使えなくなり、期限も延びる。1 日 5 通まで', async () => {
    const store = await ready();
    const first = (await invite(store)).data;
    const again = () =>
      store.owner.call<InvitationSent>(
        'post',
        org(store, `/invitations/${first.id}/resend`),
      );
    const second = await again();
    expect(second.status).toBe(200);
    const preview = async (token: string) =>
      (await api.caller()('get', `/v1/business/invitations/${token}`)).status;
    expect(await preview(first.token)).toBe(404);
    expect(await preview(second.data.token)).toBe(200);
    for (let count = 3; count <= 5; count++) {
      expect((await again()).status).toBe(200);
    }
    expect((await again()).code).toBe('INVITATION_SEND_LIMIT');
    await api.db.invitations.update({
      where: { id: first.id },
      data: { last_sent_at: new Date(Date.now() - 25 * 3600_000) },
    });
    expect((await again()).status).toBe(200);
  });

  it('同じ人を 2 回招けない。期限が切れたあとなら招き直せる。返事が届かずに送り直すと 1 通のまま', async () => {
    const store = await ready();
    const email = `${randomUUID()}@example.com`;
    const id = randomUUID();
    const first = await invite(store, { id, email });
    const retry = await invite(store, { id, email });
    expect(retry).toMatchObject({ status: 201, data: { id } });
    expect(retry.data.token).not.toBe(first.data.token);
    const twice = await invite(store, { email });
    expect(twice).toMatchObject({
      status: 409,
      code: 'INVITATION_ALREADY_SENT',
    });
    await api.db.invitations.update({
      where: { id },
      data: { expires_at: new Date(Date.now() - 1000) },
    });
    expect((await invite(store, { email })).status).toBe(201);
    const same = `${randomUUID()}@example.com`;
    const race = await Promise.all(
      Array.from({ length: 4 }, () => invite(store, { email: same })),
    );
    expect(race.map((reply) => reply.status).sort()).toEqual([
      201, 409, 409, 409,
    ]);
    const joined = await invite(store, { email: store.staff.email });
    expect(joined.code).toBe('MEMBER_ALREADY_EXISTS');
  });

  it('自分の持つ範囲を越えて招けない。オーナーは招待では作れない', async () => {
    const store = await ready();
    const rival = await createTestStore(api);
    const role = async (roles: unknown[], call?: Caller) =>
      (await invite(store, { roles }, call)).code;
    expect(await role([wholeCompany('owner')])).toBe('VALIDATION_ERROR');
    expect(
      await role([{ role: 'staff', storeId: rival.storeId, groupId: null }]),
    ).toBe('STORE_NOT_FOUND');

    const local = await addTestMember(
      api,
      store.organizationId,
      'manager',
      store.storeId,
    );
    await passSecondFactor(api, local);
    // 1 店だけの店長は、会社の口に入れない。店の口から、その店のスタッフだけを招ける
    expect(await role([wholeCompany('staff')], local.call)).toBe(
      'PERMISSION_DENIED',
    );
    const post = (body: object) =>
      local.call<InvitationSent>('post', store.path('/invitations'), body);
    const person = { name: '新人', email: `${randomUUID()}@example.com` };
    expect((await post({ ...person, role: 'manager' })).code).toBe(
      'VALIDATION_ERROR',
    );
    const sent = await post({ ...person, role: 'staff' });
    expect(sent.status).toBe(201);
    const list = await local.call<InvitationSummary[]>(
      'get',
      store.path('/invitations'),
    );
    expect(list.data).toEqual([
      expect.objectContaining({
        id: sent.data.id,
        canEdit: true,
        roles: [{ role: 'staff', storeId: store.storeId, groupId: null }],
      }),
    ]);
    // 会社全体の招待は、店の口からは見えないし触れない
    const wide = (await invite(store)).data;
    expect(
      (await local.call('delete', store.path(`/invitations/${wide.id}`))).code,
    ).toBe('INVITATION_NOT_FOUND');
  });

  it('強い操作なので、二段階を通すまで断る。スタッフと閲覧は招けない', async () => {
    const store = await createTestStore(api);
    expect((await invite(store)).code).toMatch(/^SECOND_FACTOR/);
    await passSecondFactor(api, store.staff);
    expect((await invite(store, {}, store.staff.call)).code).toBe(
      'PERMISSION_DENIED',
    );
  });
});

describe('メンバー', () => {
  it('一覧: 役割・二段階・最後に使った時刻・自分が変えられるか', async () => {
    const store = await ready();
    const list = await members(store);
    const of = (id: string) => list.find((row) => row.id === id);
    expect(of(store.owner.memberId)).toMatchObject({
      isMe: true,
      hasSecondFactor: true,
      canEdit: false,
    });
    expect(of(store.owner.memberId)!.lastActiveAt).not.toBeNull();
    expect(of(store.staff.memberId)).toMatchObject({
      isMe: false,
      hasSecondFactor: false,
      canEdit: true,
      lastActiveAt: null,
      roles: [wholeCompany('staff')],
    });
    // 店長には見えるが、強い人は変えられない
    const seen = await members(store, store.manager.call);
    expect(seen.find((row) => row.id === store.owner.memberId)?.canEdit).toBe(
      false,
    );
    expect((await store.staff.call('get', org(store, '/members'))).code).toBe(
      'PERMISSION_DENIED',
    );
  });

  it('役割を変えると、次の 1 回目から効く。自分は変えられない', async () => {
    const store = await ready();
    const path = org(store, `/members/${store.staff.memberId}`);
    const settings = async () =>
      (await store.staff.call('get', org(store, '/roles'))).status;
    expect(await settings()).toBe(403);
    const patch = (body: object, target = path) =>
      store.owner.call('patch', target, body);
    expect(
      (await patch({ name: '田中', roles: [wholeCompany('manager')] })).status,
    ).toBe(204);
    expect(await settings()).toBe(200);
    const changed = (await members(store)).find(
      (row) => row.id === store.staff.memberId,
    );
    expect(changed).toMatchObject({
      name: '田中',
      roles: [wholeCompany('manager')],
    });
    expect(
      (
        await patch(
          { roles: [wholeCompany('staff')] },
          org(store, `/members/${store.owner.memberId}`),
        )
      ).code,
    ).toBe('CANNOT_CHANGE_SELF');
    const log = await api.db.audit_logs.findFirstOrThrow({
      where: {
        organization_id: store.organizationId,
        action: 'member.role_changed',
      },
    });
    expect(log.detail).toEqual({
      rolesBefore: ['staff'],
      rolesAfter: ['manager'],
    });
  });

  it('本部はオーナーを変えられない。店長は人を変えられない', async () => {
    const store = await ready();
    const admin = await addTestMember(api, store.organizationId, 'admin');
    await passSecondFactor(api, admin);
    await passSecondFactor(api, store.manager);
    const suspend = (call: Caller, memberId: string) =>
      call('post', org(store, `/members/${memberId}/suspend`), {
        reason: 'other',
      });
    expect((await suspend(admin.call, store.owner.memberId)).code).toBe(
      'MEMBER_NOT_EDITABLE',
    );
    expect((await suspend(store.manager.call, store.staff.memberId)).code).toBe(
      'PERMISSION_DENIED',
    );
    expect((await suspend(admin.call, store.staff.memberId)).status).toBe(204);
  });

  it('止めると、ログイン・番号・端末の操作が次の 1 回目から通らない。戻すと番号もそのまま使える', async () => {
    const store = await ready();
    const person = store.device.staff;
    await api.db.staff.update({
      where: { id: person.id },
      data: { member_id: store.staff.memberId },
    });
    const operator = await store.device.signIn(person);
    const write = async () =>
      (
        await operator(
          'post',
          store.path('/mutations'),
          store.mutation(store.newReservation()),
        )
      ).status;
    const read = async () =>
      (await store.staff.call('get', '/v1/business/me/stores-today')).status;
    expect([await write(), await read()]).toEqual([200, 200]);
    const act = (action: string, body?: object) =>
      store.owner.call(
        'post',
        org(store, `/members/${store.staff.memberId}/${action}`),
        body,
      );
    expect((await act('suspend', { reason: 'suspicious' })).status).toBe(204);
    expect([await write(), await read()]).toEqual([401, 401]);
    const roster = await store.device.call<StaffMember[]>(
      'get',
      store.path('/staff-roster'),
    );
    expect(roster.data.map((row) => row.id)).not.toContain(person.id);

    expect((await act('resume')).status).toBe(204);
    await expect(store.device.signIn(person)).resolves.toBeDefined();
  });

  it('外すと一覧から消え、番号も消える。もう一度招くと戻れる', async () => {
    const store = await ready();
    await api.db.staff.update({
      where: { id: store.device.staff.id },
      data: { member_id: store.staff.memberId },
    });
    const remove = () =>
      store.owner.call(
        'post',
        org(store, `/members/${store.staff.memberId}/remove`),
        { reason: 'left' },
      );
    expect((await remove()).status).toBe(204);
    expect((await remove()).code).toBe('MEMBER_NOT_FOUND');
    expect((await members(store)).map((row) => row.id)).not.toContain(
      store.staff.memberId,
    );
    const staff = await api.db.staff.findUniqueOrThrow({
      where: { id: store.device.staff.id },
    });
    expect(staff).toMatchObject({ is_active: false, pin_hash: null });
    expect(staff.left_on).not.toBeNull();

    const again = createTestUser({ userId: store.staff.userId });
    const call = api.caller({ authorization: `Bearer ${again.token}` });
    expect((await call<Me>('get', '/v1/business/me')).data.stores).toEqual([]);
    const sent = await invite(store, {
      email: store.staff.email,
      roles: [wholeCompany('viewer')],
    });
    expect(
      (await call('post', `/v1/business/invitations/${sent.data.token}/accept`))
        .status,
    ).toBe(200);
    expect(
      (await members(store)).find((row) => row.id === store.staff.memberId),
    ).toMatchObject({ status: 'active', roles: [wholeCompany('viewer')] });
  });

  it('オーナーが 2 人で同時に互いを外しても、1 人は必ず残る', async () => {
    const store = await ready();
    const other = await addTestMember(api, store.organizationId, 'owner');
    await passSecondFactor(api, other);
    const remove = (call: Caller, memberId: string) =>
      call('post', org(store, `/members/${memberId}/remove`), {
        reason: 'left',
      });
    const replies = await Promise.all([
      remove(store.owner.call, other.memberId),
      remove(other.call, store.owner.memberId),
    ]);
    expect(replies.filter((reply) => reply.status === 204)).toHaveLength(1);
    const left = await api.db.members.count({
      where: {
        organization_id: store.organizationId,
        status: 'active',
        member_roles: { some: { role: 'owner' } },
      },
    });
    expect(left).toBe(1);
  });

  it('自分から抜けられる。最後のオーナーは抜けられない', async () => {
    const store = await ready();
    const leave = (call: Caller) =>
      call('delete', `/v1/business/me/organizations/${store.organizationId}`);
    expect((await leave(store.owner.call)).code).toBe('LAST_OWNER');
    expect((await leave(store.viewer.call)).status).toBe(204);
    expect(await actionsOf(store)).toEqual(['organization.left']);
  });

  it('二段階を外せるのは安全の権限を持つ人だけ。ほかの会社にも入っている人の分は外せない', async () => {
    const store = await ready();
    await passSecondFactor(api, store.staff);
    const reset = () =>
      store.owner.call(
        'delete',
        org(store, `/members/${store.staff.memberId}/second-factor`),
      );
    const rival = await createTestStore(api);
    const { id } = await api.db.members.create({
      data: {
        organization_id: rival.organizationId,
        user_id: store.staff.userId,
        display_name: '掛け持ち',
        member_roles: { create: { role: 'staff' } },
      },
    });
    expect((await reset()).code).toBe('MEMBER_IN_OTHER_ORGANIZATION');
    await api.db.members.delete({ where: { id } });
    expect((await reset()).status).toBe(204);
    expect(
      await api.db.second_factors.count({
        where: { user_id: store.staff.userId },
      }),
    ).toBe(0);
  });
});

describe('役割とまとまり', () => {
  it('できることを足し引きすると、既定との差だけが残り、すぐ効く。既定に戻すと差は空', async () => {
    const store = await ready();
    const read = async (role: string) =>
      (
        await store.owner.call<RoleSummary[]>('get', org(store, '/roles'))
      ).data.find((row) => row.role === role)!;
    const before = await read('viewer');
    expect(before).toMatchObject({
      isCustomizable: true,
      memberCount: 1,
      overrides: [],
    });
    const put = (role: string, permissions: readonly string[]) =>
      store.owner.call('put', org(store, `/roles/${role}`), { permissions });
    const viewerReads = async () =>
      (await store.viewer.call('get', org(store, '/members'))).status;
    expect(await viewerReads()).toBe(403);
    expect(
      (await put('viewer', [...before.permissions, 'member:read'])).status,
    ).toBe(204);
    expect((await read('viewer')).overrides).toEqual([
      { permission: 'member:read', allowed: true },
    ]);
    expect(await viewerReads()).toBe(200);
    expect((await put('viewer', before.permissions)).status).toBe(204);
    expect((await read('viewer')).overrides).toEqual([]);
    expect(await viewerReads()).toBe(403);
    // 会社だけが持つ権限は渡せない。オーナーと本部の中身は変えられない
    expect(
      (await put('viewer', [...before.permissions, 'security:write'])).code,
    ).toBe('ROLE_NOT_ASSIGNABLE');
    expect((await put('owner', [])).status).toBe(404);
  });

  it('まとまりに付けた役割は、その店だけに効く。使っている間は消せない', async () => {
    const store = await ready();
    const id = randomUUID();
    const body = { id, name: '関西', storeIds: [store.storeId] };
    const groups = org(store, '/store-groups');
    const create = () => store.owner.call('post', groups, body);
    expect((await create()).data).toEqual({ id });
    expect((await create()).data).toEqual({ id });
    const rival = await createTestStore(api);
    expect(
      (
        await store.owner.call('put', `${groups}/${id}`, {
          ...body,
          storeIds: [rival.storeId],
        })
      ).code,
    ).toBe('STORE_NOT_FOUND');
    expect(
      (
        await store.owner.call(
          'patch',
          org(store, `/members/${store.staff.memberId}`),
          { roles: [{ role: 'manager', storeId: null, groupId: id }] },
        )
      ).status,
    ).toBe(204);
    const list = await store.owner.call<StoreGroupSummary[]>('get', groups);
    expect(list.data).toEqual([
      {
        id,
        name: '関西',
        sharesAvailability: false,
        storeIds: [store.storeId],
        memberCount: 1,
      },
    ]);
    const canRead = async () =>
      (await store.staff.call('get', store.path('/members'))).status;
    expect(await canRead()).toBe(200);
    const drop = () => store.owner.call('delete', `${groups}/${id}`);
    expect((await drop()).code).toBe('STORE_GROUP_IN_USE');
    expect(
      (
        await store.owner.call('put', `${groups}/${id}`, {
          ...body,
          storeIds: [],
        })
      ).status,
    ).toBe(204);
    // どこの店の役割も無くなった人には、店があることも教えない
    expect(await canRead()).toBe(404);
    await store.owner.call(
      'patch',
      org(store, `/members/${store.staff.memberId}`),
      { roles: [wholeCompany('staff')] },
    );
    expect((await drop()).status).toBe(204);
  });
});

describe('安全・端末・名簿', () => {
  it('二段階を必須にする前に、まだの人が分かる。番号の決まりは店ごと', async () => {
    const store = await ready();
    const read = async () =>
      (
        await store.owner.call<OrganizationSecurity>(
          'get',
          org(store, '/security'),
        )
      ).data;
    expect(await read()).toMatchObject({
      requireSecondFactor: false,
      membersWithoutSecondFactor: [
        { id: store.manager.memberId },
        { id: store.staff.memberId },
        { id: store.viewer.memberId },
      ],
    });
    await store.owner.call('put', org(store, '/security'), {
      requireSecondFactor: true,
    });
    const policy = { pinIdleMinutes: 3, pinScope: 'every_write' };
    expect(
      (await store.owner.call('put', store.path('/pin-policy'), policy)).status,
    ).toBe(204);
    const after = await read();
    expect(after.requireSecondFactor).toBe(true);
    expect(after.stores).toEqual([
      { storeId: store.storeId, name: 'テスト食堂', ...policy },
    ]);
  });

  it('端末: 名前と強さを変える・切り離すと次の 1 回目から通らない・理由が残る', async () => {
    const store = await ready();
    const path = store.path(`/devices/${store.device.id}`);
    expect(
      (await store.manager.call('patch', path, { name: '厨房' })).status,
    ).toBe(204);
    const operator = await store.device.signIn(store.device.manager);
    const revoke = () => store.manager.call('delete', `${path}?reason=lost`);
    expect((await revoke()).status).toBe(204);
    expect((await revoke()).status).toBe(204);
    const roster = store.path('/staff-roster');
    expect((await store.device.call('get', roster)).code).toBe(
      'DEVICE_REVOKED',
    );
    expect((await operator('get', roster)).code).toBe('DEVICE_REVOKED');
    const logs = await api.db.audit_logs.findMany({
      where: { store_id: store.storeId, action: 'device.revoked' },
    });
    expect(logs.map((row) => row.detail)).toEqual([{ reason: 'lost' }]);
  });

  it('名簿: 役割を変えると番号を決め直し。辞める・戻る・並べ替える', async () => {
    const store = await createTestStore(api);
    const { staff, manager } = store.device;
    const call = store.manager.call;
    const list = async () =>
      (await call<StaffSummary[]>('get', store.path('/staff'))).data;
    const of = async (id: string) =>
      (await list()).find((row) => row.id === id);
    const staffPath = store.path(`/staff/${staff.id}`);
    expect((await call('patch', staffPath, { role: 'viewer' })).status).toBe(
      204,
    );
    expect(await of(staff.id)).toMatchObject({ role: 'viewer', hasPin: true });
    // 店長の番号は桁が多い。前の番号のままにしない
    await call('patch', staffPath, { role: 'manager' });
    expect(await of(staff.id)).toMatchObject({
      role: 'manager',
      hasPin: false,
    });

    expect((await call('post', `${staffPath}/leave`)).status).toBe(204);
    expect(await of(staff.id)).toMatchObject({ isActive: false });
    expect((await of(staff.id))!.leftOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await call('post', `${staffPath}/return`)).status).toBe(204);
    expect(await of(staff.id)).toMatchObject({ isActive: true, leftOn: null });

    await call('put', store.path('/staff-order'), {
      staffIds: [staff.id, manager.id],
    });
    expect((await list()).map((row) => row.id)).toEqual([staff.id, manager.id]);
    const rival = await createTestStore(api);
    expect(
      (await rival.manager.call('post', rival.path(`/staff/${staff.id}/leave`)))
        .code,
    ).toBe('STAFF_NOT_FOUND');
  });

  it('自分のログインの一覧と、1 台だけ切る', async () => {
    const me = login();
    const other = createTestUser({ userId: me.userId });
    const elsewhere = api.caller({
      authorization: `Bearer ${other.token}`,
      'user-agent': 'Mozilla/5.0 (iPad)',
    });
    await elsewhere('get', '/v1/business/me');
    const path = '/v1/business/me/sessions';
    const list = (await me.call<LoginSession[]>('get', path)).data;
    expect(list).toHaveLength(2);
    expect(list.find((row) => row.id === other.sessionId)).toMatchObject({
      userAgent: 'Mozilla/5.0 (iPad)',
      isCurrent: false,
    });
    expect(
      (await login().call('delete', `${path}/${other.sessionId}`)).status,
    ).toBe(404);
    expect((await me.call('delete', `${path}/${other.sessionId}`)).status).toBe(
      204,
    );
    expect((await elsewhere('get', path)).status).toBe(401);
    expect((await me.call('get', path)).status).toBe(200);
  });

  it('店ごとの今日: 見える店だけ。予約を見られない人には出さない', async () => {
    const store = await createTestStore(api);
    const read = async (call: Caller) =>
      (await call<StoreToday[]>('get', '/v1/business/me/stores-today')).data;
    const [today] = await read(store.owner.call);
    expect(today).toMatchObject({
      storeId: store.storeId,
      groupCount: 0,
      webReception: 'on',
      unsentDeviceCount: 0,
    });
    await api.db.reservations.create({
      data: {
        store_id: store.storeId,
        code: randomUUID().slice(0, 8).toUpperCase(),
        source: 'phone',
        status: 'confirmed',
        is_unassigned: true,
        service_date: new Date(`${today.serviceDate}T00:00:00Z`),
        start_at: new Date(Date.now() + 3600_000),
        end_at: new Date(Date.now() + 7200_000),
        party_size: 3,
      },
    });
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { web_paused_until: new Date(Date.now() + 3600_000) },
    });
    expect(await read(store.staff.call)).toEqual([
      expect.objectContaining({
        groupCount: 1,
        coverCount: 3,
        upcomingCount: 1,
        // 受付管理の項目が無くても、未配席の予約は要対応として数える
        openInboxCount: 1,
        webReception: 'paused',
      }),
    ]);
    expect(await read(login().call)).toEqual([]);
  });

  it('要対応の件数は、店舗の画面と同じ条件で数える', async () => {
    const store = await createTestStore(api);
    const read = async () => {
      const { data } = await store.owner.call<StoreToday[]>(
        'get',
        '/v1/business/me/stores-today',
      );
      return data[0];
    };
    const { serviceDate } = await read();
    const book = async (
      status: 'confirmed' | 'seated' | 'left',
      fromNowMs: number,
      tableId: string,
    ) => {
      const [id, start] = [randomUUID(), new Date(Date.now() + fromNowMs)];
      const end = new Date(start.getTime() + 3600_000);
      await api.db.reservations.create({
        data: {
          id,
          store_id: store.storeId,
          code: id.slice(0, 8),
          source: 'phone',
          status,
          service_date: new Date(`${serviceDate}T00:00:00Z`),
          start_at: start,
          end_at: end,
          is_unassigned: false,
          party_size: 2,
        },
      });
      await api.db.reservation_tables.create({
        data: {
          reservation_id: id,
          store_id: store.storeId,
          table_id: tableId,
          start_at: start,
          end_at: end,
          is_blocking: false,
        },
      });
      const seat = { tableIds: [tableId], startMs: start.getTime() };
      return { [id]: { ...seat, partySize: 2 } };
    };
    const review = (snapshot: object) =>
      api.db.service_days.upsert({
        where: {
          store_id_service_date: {
            store_id: store.storeId,
            service_date: new Date(`${serviceDate}T00:00:00Z`),
          },
        },
        create: {
          store_id: store.storeId,
          service_date: new Date(`${serviceDate}T00:00:00Z`),
          state: 'frozen',
          reviewed_snapshot: snapshot,
        },
        update: { reviewed_snapshot: snapshot },
      });
    const count = async () => (await read()).openInboxCount;
    const [one, two] = store.tableIds;
    const seated = await book('seated', -3600_000, one);
    const later = await book('confirmed', 2 * 3600_000, two);
    expect(await count()).toBe(0);
    // 15 分以内に来店する予約の卓を、前の予約が使用している
    const next = await book('confirmed', 10 * 60_000, one);
    expect(await count()).toBe(1);

    // 配席を確認したあとに変わったところは、何件あっても 1 件と数える
    const all = { ...seated, ...later, ...next };
    await review(all);
    expect(await count()).toBe(1);
    await review(seated);
    expect(await count()).toBe(2);
    const [laterId] = Object.keys(later);
    await review({ ...all, [laterId]: { ...later[laterId], partySize: 5 } });
    expect(await count()).toBe(2);
    // 退店した予約は、変わったところに含めない
    const gone = await book('left', -2 * 3600_000, two);
    await review({ ...all, ...gone });
    expect(await count()).toBe(1);
    // 配席の確認そのものが未対応のときは、二重に数えない
    await review(seated);
    const item = await api.db.inbox_items.create({
      data: { store_id: store.storeId, kind: 'freeze_confirm' },
    });
    expect(await count()).toBe(2);

    // 本日の配席の確認は、自動配席が卓を変更する予約が残っているときだけ数える
    await review({ ...all, ...gone });
    await api.db.inbox_items.update({
      where: { id: item.id },
      data: { payload: { serviceDate } },
    });
    expect(await count()).toBe(1);
    await api.db.service_days.updateMany({
      where: { store_id: store.storeId },
      data: { state: 'open' },
    });
    expect(await count()).toBe(2);
    await api.db.reservations.updateMany({
      where: { id: { in: Object.keys({ ...later, ...next }) } },
      data: { lock_kind: 'table' },
    });
    expect(await count()).toBe(1);
  });
});

describe('操作の履歴', () => {
  it('だれが・何を・だれに。続きを読んでも抜けず、店の口は自分の店だけ', async () => {
    const store = await ready();
    const names = ['一', '二', '三', '四', '五'];
    for (const name of names) {
      await store.manager.call('post', store.path('/staff'), { name });
    }
    await invite(store);
    // 権限の無い操作は、断ったあとに書く（待たせない）
    await store.staff.call('post', org(store, '/invitations'), {});
    const where = { organization_id: store.organizationId, result: 'denied' };
    while ((await api.db.audit_logs.count({ where })) === 0) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }

    const read = (path: string, call = store.owner.call) =>
      call<Page<AuditLogEntry>>('get', path);
    const seen: AuditLogEntry[] = [];
    let cursor: string | null = null;
    do {
      const page: Page<AuditLogEntry> = (
        await read(
          org(store, `/audit-logs?limit=3${cursor ? `&cursor=${cursor}` : ''}`),
        )
      ).data;
      seen.push(...page.items);
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen.map((row) => row.action)).toEqual([
      'permission.denied',
      'invitation.created',
      ...names.map(() => 'staff.created'),
    ]);
    expect(seen[2]).toMatchObject({
      actorKind: 'member',
      actorName: 'managerの人',
      targetName: '五',
      storeName: 'テスト食堂',
    });
    const denied = await read(org(store, '/audit-logs?onlyDenied=true'));
    expect(denied.data.items.map((row) => row.result)).toEqual(['denied']);
    expect(denied.data.items[0]?.targetName).toMatch(/^[a-z_]+:[a-z_]+$/);
    const people = await read(org(store, '/audit-logs?category=security'));
    expect(people.data.items.map((row) => row.action)).toEqual([
      'permission.denied',
    ]);

    const local = await addTestMember(
      api,
      store.organizationId,
      'manager',
      store.storeId,
    );
    const mine = await read(store.path('/audit-logs'), local.call);
    expect(mine.data.items.map((row) => row.action)).toEqual(
      names.map(() => 'staff.created'),
    );
    expect((await read(store.path('/audit-logs'), store.staff.call)).code).toBe(
      'PERMISSION_DENIED',
    );
  });

  it('書き出し: 理由が要り、件数が残り、式として動く文字は文字のまま', async () => {
    const store = await ready();
    await store.manager.call('post', store.path('/staff'), {
      name: '=HYPERLINK("x")',
    });
    const today = new Date().toISOString().slice(0, 10);
    const range = {
      from: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10),
      to: new Date(Date.now() + 86_400_000).toISOString().slice(0, 10),
    };
    const post = (body: object) =>
      store.owner.call<AuditExport>(
        'post',
        org(store, '/audit-logs/export'),
        body,
      );
    expect((await post({ from: today, to: today })).code).toBe(
      'VALIDATION_ERROR',
    );
    const file = await post({ ...range, reason: '月末の点検' });
    expect(file.data.rowCount).toBe(1);
    expect(file.data.csv.startsWith('\uFEFF"日時"')).toBe(true);
    expect(file.data.csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(file.data.csv).toContain('スタッフを追加しました');
    const log = await api.db.export_logs.findFirstOrThrow({
      where: { organization_id: store.organizationId },
    });
    expect(log).toMatchObject({
      kind: 'audit',
      reason: '月末の点検',
      row_count: 1,
      member_id: store.owner.memberId,
    });
    expect((await actionsOf(store)).at(-1)).toBe('audit.exported');
  });
});
