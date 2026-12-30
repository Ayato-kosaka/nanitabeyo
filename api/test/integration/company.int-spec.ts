import { randomUUID } from 'node:crypto';
import type {
  SupportOrganization,
  SupportThread,
  SupportThreadDetail,
} from '@shared/contracts/alerts';
import type { Page } from '@shared/contracts/common';
import {
  CLOSING_GRACE_DAYS,
  type ClosedOrganization,
  type ClosingStatus,
  type DataExport,
  type OrganizationProfile,
  type OwnershipStatus,
  type OwnerTransfer,
  type SsoStatus,
  type StoreCopyPreview,
} from '@shared/contracts/company';
import type { Me, MemberSummary } from '@shared/contracts/identity';
import { ClosingService } from '../../src/v1/business/company/closing.service';
import { MembersService } from '../../src/v1/business/identity/members.service';
import { OwnerTransfersService } from '../../src/v1/business/identity/owner-transfers.service';
import { startTestApi, type Caller, type TestApi } from './support/api';
import { createTestUser, type TestUser } from './support/auth';
import {
  addTestMember,
  createTestStore,
  passSecondFactor,
  type TestStore,
} from './support/store';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());

const org = (store: { organizationId: string }, rest: string) =>
  `/v1/business/organizations/${store.organizationId}${rest}`;
const ready = async () => {
  const store = await createTestStore(api);
  await passSecondFactor(api, store.owner);
  return store;
};
const operator = async (role: 'admin' | 'support') => {
  const user = createTestUser();
  await api.db.operators.create({ data: { user_id: user.userId, role } });
  await passSecondFactor(api, user);
  return {
    ...user,
    call: api.caller({ authorization: `Bearer ${user.token}` }),
  };
};
const actionsOf = async (store: TestStore) =>
  (
    await api.db.audit_logs.findMany({
      where: { organization_id: store.organizationId, result: 'ok' },
      orderBy: { id: 'asc' },
      select: { action: true },
    })
  ).map((row) => row.action);
const rolesOf = async (memberId: string) =>
  (await api.db.member_roles.findMany({ where: { member_id: memberId } })).map(
    (row) => row.role,
  );
const addSecondStore = async (store: TestStore, name = '2 号店') => {
  const id = randomUUID();
  await api.db.stores.create({
    data: {
      id,
      organization_id: store.organizationId,
      display_name: name,
      timezone: 'Asia/Tokyo',
      store_settings: { create: { web_enabled: false } },
      store_sync: { create: {} },
    },
  });
  return id;
};

describe('オーナーの移譲', () => {
  const start = async (keepRole: 'owner' | 'admin' | null = 'admin') => {
    const store = await ready();
    const heir = await addTestMember(api, store.organizationId, 'admin');
    await passSecondFactor(api, heir);
    const sent = await store.owner.call<{ id: string }>(
      'post',
      org(store, '/owner-transfers'),
      { toMemberId: heir.memberId, keepRole },
    );
    expect(sent.status).toBe(201);
    return { store, heir, id: sent.data.id };
  };
  const answer = (call: Caller, id: string, accept: boolean) =>
    call('post', `/v1/business/me/owner-transfers/${id}/answer`, { accept });
  const settle = (after: number) =>
    api.get(OwnerTransfersService).settleDue(new Date(Date.now() + after));

  it('申請 → 承諾 → 72 時間後に成立。成立から 7 日は受取口座を変更できない', async () => {
    const { store, heir, id } = await start();
    const mine = await heir.call<OwnerTransfer[]>(
      'get',
      '/v1/business/me/owner-transfers',
    );
    expect(mine.data).toEqual([
      expect.objectContaining({ id, status: 'requested', effectiveAt: null }),
    ]);
    expect((await answer(heir.call, id, true)).status).toBe(204);
    // 同じ返事を 2 回送っても、待つ時間は最初の返事から
    const before = await api.db.owner_transfers.findUniqueOrThrow({
      where: { id },
    });
    expect((await answer(heir.call, id, true)).status).toBe(204);
    const row = await api.db.owner_transfers.findUniqueOrThrow({
      where: { id },
    });
    expect(row.effective_at).toEqual(before.effective_at);

    await settle(71 * HOUR);
    expect(await rolesOf(heir.memberId)).toEqual(['admin']);
    await settle(73 * HOUR);
    expect(await rolesOf(heir.memberId)).toEqual(['owner']);
    expect(await rolesOf(store.owner.memberId)).toEqual(['admin']);
    await settle(73 * HOUR);
    expect(await actionsOf(store)).toEqual([
      'owner_transfer.requested',
      'owner_transfer.accepted',
      'owner_transfer.completed',
    ]);

    // 成立を今にして確認する。受取口座の API は、どの操作でも同じ所で断る
    await api.db.owner_transfers.update({
      where: { id },
      data: { completed_at: new Date() },
    });
    const ownership = await heir.call<OwnershipStatus>(
      'get',
      org(store, '/ownership'),
    );
    expect(ownership.data).toMatchObject({
      owners: [{ memberId: heir.memberId }],
      transfer: null,
      payoutLockedUntil: expect.any(String),
    });
    const payout = await heir.call(
      'post',
      org(store, '/payment-account/onboarding-link'),
    );
    expect(payout.code).toBe('PAYOUT_LOCKED');
  });

  it('全オーナーと受ける人に通知が出る', async () => {
    const { store, heir, id } = await start();
    await answer(heir.call, id, true);
    const rows = await api.db.alert_deliveries.findMany({
      where: { organization_id: store.organizationId, channel: 'screen' },
    });
    const people = (event: string) =>
      new Set(rows.filter((r) => r.event === event).map((r) => r.member_id));
    expect(people('owner_transfer.changed')).toEqual(
      new Set([store.owner.memberId, heir.memberId]),
    );
  });

  it('成立する前なら渡す側も受ける側も取り消せる。待っている間に外れたら成立しない', async () => {
    const first = await start();
    await answer(first.heir.call, first.id, true);
    const url = org(first.store, `/owner-transfers/${first.id}`);
    expect((await first.store.owner.call('delete', url)).status).toBe(204);
    expect((await first.store.owner.call('delete', url)).code).toBe(
      'OWNER_TRANSFER_NOT_FOUND',
    );
    await settle(80 * HOUR);
    expect(await rolesOf(first.heir.memberId)).toEqual(['admin']);

    const second = await start();
    await answer(second.heir.call, second.id, true);
    await api.db.members.update({
      where: { id: second.heir.memberId },
      data: { status: 'suspended' },
    });
    await settle(80 * HOUR);
    expect(await rolesOf(second.store.owner.memberId)).toEqual(['owner']);
  });

  it('本人以外・ほかの会社・二段階を通していない人は進められない。同時に 2 件は申請できない', async () => {
    const { store, heir, id } = await start();
    const other = await ready();
    expect((await answer(other.owner.call, id, true)).code).toBe(
      'OWNER_TRANSFER_NOT_FOUND',
    );
    expect(
      (await other.owner.call('delete', org(other, `/owner-transfers/${id}`)))
        .code,
    ).toBe('OWNER_TRANSFER_NOT_FOUND');
    await passSecondFactor(api, heir, new Date(Date.now() - 11 * 60_000));
    expect((await answer(heir.call, id, true)).code).toBe(
      'SECOND_FACTOR_REQUIRED',
    );
    const again = await store.owner.call(
      'post',
      org(store, '/owner-transfers'),
      { toMemberId: heir.memberId, keepRole: null },
    );
    expect(again.code).toBe('OWNER_TRANSFER_PENDING');
    // 本部は、自分へ移譲させられない
    await passSecondFactor(api, heir);
    const steal = await heir.call('post', org(store, '/owner-transfers'), {
      toMemberId: heir.memberId,
      keepRole: null,
    });
    expect(steal.code).toBe('PERMISSION_DENIED');
  });

  it('退会を選ぶと、成立と同時に会社から外れる。運営の代行は 2 人の確認と 7 日が要る', async () => {
    const left = await start(null);
    await answer(left.heir.call, left.id, true);
    await settle(73 * HOUR);
    const gone = await api.db.members.findUniqueOrThrow({
      where: { id: left.store.owner.memberId },
    });
    expect(gone.status).toBe('removed');

    const store = await ready();
    const heir = await addTestMember(api, store.organizationId, 'manager');
    await passSecondFactor(api, heir);
    const [a, b, support] = [
      await operator('admin'),
      await operator('admin'),
      await operator('support'),
    ];
    const url = `/v1/admin/organizations/${store.organizationId}/owner-recovery`;
    const input = { toMemberId: heir.memberId, basis: 'registry' };
    // 問い合わせを受けるだけの担当者には、会社に入れる人を変えさせない
    expect((await support.call('post', url, input)).status).toBe(404);
    const sent = await a.call<{ id: string }>('post', url, input);
    expect(sent.status).toBe(201);
    expect((await answer(heir.call, sent.data.id, true)).code).toBe(
      'OTHER_OPERATOR_REQUIRED',
    );
    const approve = `/v1/admin/owner-recoveries/${sent.data.id}/approve`;
    expect((await a.call('post', approve)).code).toBe(
      'OTHER_OPERATOR_REQUIRED',
    );
    expect((await b.call('post', approve)).status).toBe(204);
    const seen = await a.call<SupportOrganization>(
      'get',
      `/v1/admin/organizations/${store.organizationId}`,
    );
    expect(seen.data.recovery).toMatchObject({ requestedByMe: true });
    await settle(6 * DAY);
    expect(await rolesOf(heir.memberId)).toEqual(['manager']);
    await settle(7 * DAY + HOUR);
    expect(await rolesOf(heir.memberId)).toEqual(['owner']);
  });
});

describe('一般向けの退会', () => {
  const withdraw = (user: TestUser) =>
    api.get(MembersService).withdraw(user.userId);

  it('唯一のオーナーは断り、2 人目がいれば外れる。1 つの会社で断ったら、ほかの会社からも外れない', async () => {
    const store = await ready();
    const other = await ready();
    await api.db.members.create({
      data: {
        organization_id: other.organizationId,
        user_id: store.owner.userId,
        display_name: '兼務',
        member_roles: { create: { role: 'staff' } },
      },
    });
    await expect(withdraw(store.owner)).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'BUSINESS_OWNER_TRANSFER_REQUIRED',
      }),
    });
    const count = () =>
      api.db.members.count({
        where: { user_id: store.owner.userId, status: 'active' },
      });
    expect(await count()).toBe(2);
    await addTestMember(api, store.organizationId, 'owner');
    await withdraw(store.owner);
    expect(await count()).toBe(0);
  });

  it('店舗に関係のない人は、そのまま通る', async () => {
    await expect(withdraw(createTestUser())).resolves.toBeUndefined();
  });
});

describe('会社の情報と規約', () => {
  it('先に変更した人の内容を上書きしない。履歴には項目の名前だけを残す', async () => {
    const store = await ready();
    const url = org(store, '/profile');
    const { data } = await store.owner.call<OrganizationProfile>('get', url);
    const input = {
      revision: data.revision,
      name: '株式会社テスト',
      kind: 'corporation',
      representativeName: '代表 太郎',
      postalCode: '１５０-０００１',
      address: '東京都渋谷区',
      contactEmail: 'office@example.com',
      contactPhone: '03-0000-0001',
      invoiceRegistrationNumber: 't1234567890123',
    };
    expect((await store.owner.call('put', url, input)).status).toBe(204);
    expect((await store.owner.call('put', url, input)).code).toBe(
      'EDITED_BY_OTHERS',
    );
    const saved = await store.owner.call<OrganizationProfile>('get', url);
    expect(saved.data).toMatchObject({
      name: '株式会社テスト',
      postalCode: '1500001',
      invoiceRegistrationNumber: 'T1234567890123',
    });
    const log = await api.db.audit_logs.findFirstOrThrow({
      where: {
        organization_id: store.organizationId,
        action: 'organization.updated',
      },
    });
    expect(JSON.stringify(log.detail)).not.toMatch(/渋谷|太郎|example/);
    expect((await store.manager.call('get', url)).code).toBe(
      'PERMISSION_DENIED',
    );
  });

  it('同意はいまの版にだけ残り、2 回送っても 1 件', async () => {
    const store = await ready();
    const url = org(store, '/profile');
    const { data } = await store.owner.call<OrganizationProfile>('get', url);
    const documents = data.agreements.map(({ kind, version }) => ({
      kind,
      version,
    }));
    const sign = (list: object[]) =>
      store.owner.call('post', org(store, '/agreements'), {
        signerName: '代表 太郎',
        documents: list,
      });
    expect(
      (await sign([{ kind: documents[0].kind, version: '1999-01' }])).code,
    ).toBe('EDITED_BY_OTHERS');
    expect((await sign(documents)).status).toBe(204);
    expect((await sign(documents)).status).toBe(204);
    expect(
      await api.db.agreements.count({
        where: { organization_id: store.organizationId },
      }),
    ).toBe(documents.length);
    const after = await store.owner.call<OrganizationProfile>('get', url);
    expect(after.data.agreements.every((item) => item.agreedAt)).toBe(true);
  });
});

describe('店舗の設定のコピー', () => {
  it('確認した内容だけがコピーされ、確認の後に変わっていたら断る。ほかの会社の店舗は選べない', async () => {
    const store = await ready();
    const target = await addSecondStore(store);
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { web_max_party: 9 },
    });
    const input = {
      fromStoreId: store.storeId,
      toStoreId: target,
      parts: ['reception', 'hours'],
    };
    const preview = () =>
      store.owner.call<StoreCopyPreview>(
        'post',
        org(store, '/store-copies/preview'),
        input,
      );
    const seen = await preview();
    expect(seen.status).toBe(200);
    expect(
      seen.data.changes.filter((row) => row.kind === 'replace').length,
    ).toBeGreaterThan(0);
    const settings = () =>
      api.db.store_settings.findUniqueOrThrow({ where: { store_id: target } });
    expect((await settings()).web_max_party).not.toBe(9);

    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { web_max_party: 12, lock_no: { increment: 1 } },
    });
    const copy = (revision: string) =>
      store.owner.call('post', org(store, '/store-copies'), {
        ...input,
        revision,
      });
    expect((await copy(seen.data.revision)).code).toBe('EDITED_BY_OTHERS');
    const fresh = await preview();
    expect(await copy(fresh.data.revision)).toMatchObject({ status: 204 });
    expect((await settings()).web_max_party).toBe(12);
    // ネット予約を始めるかどうかは、店舗ごとに決める
    expect((await settings()).web_enabled).toBe(false);

    const other = await ready();
    const stolen = await store.owner.call(
      'post',
      org(store, '/store-copies/preview'),
      { ...input, fromStoreId: other.storeId },
    );
    expect(stolen.code).toBe('STORE_NOT_FOUND');
  });
});

describe('書き出し・解約・再開・削除', () => {
  const PHONE = '+819000000000';
  const withGuest = async () => {
    const store = await ready();
    const guest = await api.db.guests.create({
      data: {
        organization_id: store.organizationId,
        name: '=予約 花子',
        phone_e164: PHONE,
        note: '窓側を希望',
      },
    });
    return { store, guest };
  };
  const exportAll = (call: Caller, url: string) =>
    call<DataExport>('post', url, { reason: '保管のため' });
  const close = (store: TestStore, confirmName = 'テスト') =>
    store.owner.call('post', org(store, '/close'), {
      confirmName,
      reason: 'cost',
      note: null,
    });

  it('7 つのファイルに分けて書き出し、記録と通知を残す。店長は書き出せない', async () => {
    const { store } = await withGuest();
    const url = org(store, '/exports');
    const sent = await exportAll(store.owner.call, url);
    expect(sent.status).toBe(200);
    expect(sent.data.files.map((file) => file.name)).toEqual([
      'stores',
      'reservations',
      'guests',
      'menus',
      'courses',
      'staff',
      'payments',
    ]);
    const guests = sent.data.files.find((file) => file.name === 'guests')!;
    expect(guests.rowCount).toBe(1);
    // 表計算ソフトで式として動かない
    expect(guests.csv).toContain("'=予約 花子");
    const staff = sent.data.files.find((file) => file.name === 'staff')!;
    expect(staff.csv).not.toMatch(/scrypt|hash|4815/);
    expect(
      await api.db.export_logs.findMany({
        where: { organization_id: store.organizationId },
        select: { kind: true, reason: true },
      }),
    ).toEqual([{ kind: 'all', reason: '保管のため' }]);
    await passSecondFactor(api, store.manager);
    expect((await exportAll(store.manager.call, url)).code).toBe(
      'PERMISSION_DENIED',
    );
  });

  it('今後の予約が残っていれば断る。会社名が違えば断る', async () => {
    const { store } = await withGuest();
    expect((await close(store, 'ちがう会社')).code).toBe(
      'ORGANIZATION_NAME_MISMATCH',
    );
    const mutation = store.mutation(store.newReservation());
    const added = await store.owner.call(
      'post',
      store.path('/mutations'),
      mutation,
    );
    expect(added.status).toBe(200);
    const status = await store.owner.call<ClosingStatus>(
      'get',
      org(store, '/closing'),
    );
    expect(status.data.stores).toEqual([
      expect.objectContaining({ id: store.storeId, upcomingCount: 1 }),
    ]);
    const refused = await close(store);
    expect(refused).toMatchObject({
      status: 409,
      code: 'RESERVATIONS_AFFECTED',
    });
    // 断ったときに、受付だけが止まったままにならない
    const settings = await api.db.store_settings.findUniqueOrThrow({
      where: { store_id: store.storeId },
    });
    expect(settings.web_enabled).toBe(true);
  });

  it('解約 → 猶予の間は書き出しと再開ができる → 再開すると、解約の前からあった閉店はそのまま', async () => {
    const { store } = await withGuest();
    const old = await addSecondStore(store, '前に閉じた店舗');
    await api.db.stores.update({
      where: { id: old },
      data: { status: 'closed', closed_at: new Date('2026-01-01') },
    });
    expect((await close(store)).status).toBe(204);
    const blocked = await store.owner.call('get', store.path('/reception'));
    expect(blocked.status).toBeGreaterThanOrEqual(403);

    const me = '/v1/business/me/closed-organizations';
    const list = await store.owner.call<ClosedOrganization[]>('get', me);
    expect(list.data).toEqual([
      expect.objectContaining({ id: store.organizationId, name: 'テスト' }),
    ]);
    const mine = `${me}/${store.organizationId}`;
    // オーナーでなかった人・ほかの会社の人には、無いのと同じ
    const manager = await store.manager.call<ClosedOrganization[]>('get', me);
    expect(manager.data).toEqual([]);
    expect((await store.manager.call('post', `${mine}/restore`)).code).toBe(
      'ORGANIZATION_NOT_FOUND',
    );
    const other = await ready();
    expect((await exportAll(other.owner.call, `${mine}/export`)).code).toBe(
      'ORGANIZATION_NOT_FOUND',
    );
    expect((await exportAll(store.owner.call, `${mine}/export`)).status).toBe(
      200,
    );
    expect((await store.owner.call('post', `${mine}/restore`)).status).toBe(
      204,
    );
    const stores = await api.db.stores.findMany({
      where: { organization_id: store.organizationId },
      orderBy: { created_at: 'asc' },
      select: { id: true, status: true },
    });
    expect(stores.find((row) => row.id === store.storeId)?.status).toBe(
      'active',
    );
    expect(stores.find((row) => row.id === old)?.status).toBe('closed');
    const seen = await store.owner.call<Me>('get', '/v1/business/me');
    expect(seen.data.organizations.map((row) => row.id)).toEqual([
      store.organizationId,
    ]);
  });

  it('CLOSING_GRACE_DAYS が過ぎたら、お客様の情報を消し、履歴は残す。再開もできない', async () => {
    const { store, guest } = await withGuest();
    await close(store);
    const purge = (after: number) =>
      api.get(ClosingService).purgeDue(new Date(Date.now() + after));
    await purge((CLOSING_GRACE_DAYS - 1) * DAY);
    const read = () =>
      api.db.guests.findUniqueOrThrow({ where: { id: guest.id } });
    expect((await read()).phone_e164).toBe(PHONE);
    await purge((CLOSING_GRACE_DAYS + 1) * DAY);
    expect(await read()).toMatchObject({
      phone_e164: null,
      note: null,
      anonymized_at: expect.any(Date),
    });
    expect((await read()).name).not.toContain('花子');
    expect(await actionsOf(store)).toEqual(
      expect.arrayContaining(['organization.closed', 'organization.purged']),
    );
    const list = await store.owner.call<ClosedOrganization[]>(
      'get',
      '/v1/business/me/closed-organizations',
    );
    expect(list.data).toEqual([]);
  });
});

describe('問い合わせと SSO', () => {
  const PATH = '/v1/business/me/support-threads';
  const ask = (store: TestStore, call: Caller, id: string = randomUUID()) =>
    call<SupportThreadDetail>('post', PATH, {
      id,
      organizationId: store.organizationId,
      storeId: store.storeId,
      subject: '印刷できません',
      body: '日報が印刷できません',
      screen: '/app/:id/insights/day',
      appVersion: '1.0.0',
    });

  it('送る → 運営が返信する → 本人に通知が出る → 返信すると要返信に戻る。送り直しは 1 件', async () => {
    const store = await ready();
    const id = randomUUID();
    const [first, second] = await Promise.all([
      ask(store, store.staff.call, id),
      ask(store, store.staff.call, id),
    ]);
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(first.data).toMatchObject({
      code: expect.stringMatching(/^S-[A-Z0-9]{6}$/),
      status: 'open',
      screen: null,
      messages: [{ authorKind: 'member', body: '日報が印刷できません' }],
    });

    const support = await operator('support');
    const url = `/v1/admin/support-threads/${id}`;
    const message = { id: randomUUID(), body: '確認しました' };
    const replied = await support.call<SupportThreadDetail>(
      'post',
      `${url}/messages`,
      message,
    );
    expect(replied.data).toMatchObject({
      status: 'waiting',
      screen: '/app/:id/insights/day',
    });
    await support.call('post', `${url}/messages`, message);
    const alerts = await store.staff.call('get', '/v1/business/me/alerts');
    expect(alerts.data.unreadCount).toBe(1);
    expect(alerts.data.items[0]).toMatchObject({
      event: 'support.replied',
      path: `/app/help?thread=${id}`,
    });
    const answered = await store.staff.call<SupportThreadDetail>(
      'post',
      `${PATH}/${id}/messages`,
      { id: randomUUID(), body: '解決しました' },
    );
    expect(answered.data.messages).toHaveLength(3);
    // 運営の担当者の名前は見せない
    expect(answered.data.messages[1].authorName).toBe('なに食べよ サポート');
    const list = await support.call<Page<SupportThread>>(
      'get',
      '/v1/admin/support-threads?status=open&limit=100',
    );
    expect(list.data.items.map((row) => row.id)).toContain(id);
    expect((await support.call('post', `${url}/close`)).status).toBe(204);
  });

  it('見えるのは自分のものと、オーナー・本部。ほかの会社・外れた人・運営でない人には見えない', async () => {
    const store = await ready();
    const { data } = await ask(store, store.staff.call);
    const url = `${PATH}/${data.id}`;
    expect((await store.owner.call('get', url)).status).toBe(200);
    expect((await store.manager.call('get', url)).status).toBe(404);
    const other = await ready();
    expect((await other.owner.call('get', url)).status).toBe(404);
    const reply = { id: randomUUID(), body: 'x' };
    expect(
      (await other.owner.call('post', `${url}/messages`, reply)).status,
    ).toBe(404);
    // ほかの会社の店舗を付けて送れない
    const mixed = await ask(
      { ...store, storeId: other.storeId } as TestStore,
      store.staff.call,
    );
    expect(mixed.code).toBe('STORE_NOT_FOUND');
    const admin = await store.owner.call('get', '/v1/admin/support-threads');
    expect(admin.status).toBeGreaterThanOrEqual(403);
    await api.db.members.update({
      where: { id: store.staff.memberId },
      data: { status: 'removed' },
    });
    expect((await store.staff.call('get', url)).status).toBe(404);
  });

  it('SSO は相談を受け付け、運営が登録する。同じドメインを 2 社に付けない', async () => {
    const store = await ready();
    const url = org(store, '/sso');
    const asked = await store.owner.call<SupportThreadDetail>(
      'post',
      `${url}/requests`,
      { provider: 'entra', domains: ['Example.co.jp'], note: null },
    );
    expect(asked.status).toBe(201);
    const read = async () =>
      (await store.owner.call<SsoStatus>('get', url)).data;
    expect(await read()).toMatchObject({
      connection: null,
      request: { threadId: asked.data.id },
    });
    const admin = await operator('admin');
    const domain = `${randomUUID().slice(0, 8)}.example.co.jp`;
    const input = {
      providerId: randomUUID(),
      domains: [domain],
      status: 'testing',
    };
    const put = (target: TestStore, body: object) =>
      admin.call(
        'put',
        `/v1/admin/organizations/${target.organizationId}/sso`,
        body,
      );
    expect((await put(store, input)).status).toBe(204);
    expect((await read()).connection).toMatchObject({
      domains: [domain],
      status: 'testing',
      trustsIdpMfa: false,
    });
    const other = await ready();
    expect(
      (await put(other, { ...input, providerId: randomUUID() })).status,
    ).toBe(409);
  });
});

it('会社の API は、ほかの会社の人・店長・スタッフ・端末からは利用できない', async () => {
  const store = await ready();
  const other = await ready();
  await passSecondFactor(api, store.manager);
  const calls: [Parameters<Caller>[0], string, object?][] = [
    ['get', '/profile'],
    ['put', '/profile', {}],
    ['put', '/guest-retention', { months: null }],
    ['post', '/agreements', {}],
    ['post', '/store-copies', {}],
    ['post', '/exports', { reason: 'x' }],
    ['get', '/closing'],
    ['post', '/close', { confirmName: 'テスト' }],
    ['post', '/sso/requests', {}],
    ['post', '/owner-transfers', {}],
  ];
  for (const [method, rest, body] of calls) {
    const url = org(store, rest);
    expect((await other.owner.call(method, url, body)).status).toBe(404);
    for (const call of [store.manager.call, store.staff.call]) {
      expect((await call(method, url, body)).code).toBe('PERMISSION_DENIED');
    }
    expect(
      (await store.device.call(method, url, body)).status,
    ).toBeGreaterThanOrEqual(401);
  }
  const members = await store.owner.call<MemberSummary[]>(
    'get',
    org(store, '/members'),
  );
  expect(members.data).toHaveLength(4);
});
