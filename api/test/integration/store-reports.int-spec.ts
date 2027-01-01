import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { InboxList } from '@shared/contracts/inbox';
import type { OpsStoreReport } from '@shared/contracts/ops';
import type { StoreReport, StoreReportList } from '@shared/contracts/voices';
import type { CreateRestaurantReportResponse } from '@shared/v1/res';
import { lockStoreMedia } from '../../src/v1/dish-media/store-media-writes';
import { type Caller, startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  createReader,
  openShop as openShopOf,
  type Shop,
  visitorOf,
} from './support/menu';
import { alterAsOwner } from './support/owner';
import { inOrder } from './support/race';
import {
  createTestStore,
  nameTestUser,
  passSecondFactor,
  type TestStore,
} from './support/store';

const DAY_MS = 86_400_000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS);

let api: TestApi;
let operator: Caller;
let operatorId: string;
beforeAll(async () => {
  api = await startTestApi();
  ({ call: operator, userId: operatorId } = await createOperator());
});
afterAll(() => api?.close());
jest.setTimeout(60_000);

async function createOperator(): Promise<{ call: Caller; userId: string }> {
  const user = createTestUser();
  await api.db.operators.create({
    data: { user_id: user.userId, role: 'admin' },
  });
  await passSecondFactor(api, user);
  return {
    userId: user.userId,
    call: api.caller({ authorization: `Bearer ${user.token}` }),
  };
}
const openShop = (isVerified = true) => openShopOf(api, isVerified);
const verify = ({ store }: Shop) =>
  api.db.stores.update({
    where: { id: store.storeId },
    data: { verification_status: 'verified', verified_at: new Date() },
  });
const report = (
  { restaurantId }: Shop,
  field: string,
  proposedValue?: string,
  call = visitorOf(api),
) =>
  call<CreateRestaurantReportResponse>('post', '/v1/restaurant-reports', {
    restaurantId,
    field,
    proposedValue,
  });
/** 報告を受け付けて、ID を返す */
async function reported(...args: Parameters<typeof report>): Promise<string> {
  const { status, data } = await report(...args);
  expect([status, data.alreadyReported]).toEqual([201, false]);
  return data.reportId;
}
const rowOf = (id: string) =>
  api.db.restaurant_reports.findUniqueOrThrow({ where: { id } });
const statusOf = async (...ids: string[]) =>
  Promise.all(ids.map(async (id) => (await rowOf(id)).status));
const change = (id: string, data: object) =>
  api.db.restaurant_reports.update({ where: { id }, data });
const answer = (
  { store }: { store: TestStore },
  id: string,
  value: 'accepted' | 'disputed',
  name?: string,
) =>
  store.manager.call<StoreReport>(
    'post',
    store.path(`/voices/reports/${id}/answer`),
    { answer: value, name },
  );
const accepted = async (shop: Shop, id: string, name?: string) =>
  expect((await answer(shop, id, 'accepted', name)).status).toBe(200);
const inboxOf = async ({ store }: Shop, status: 'open' | 'done') =>
  (
    await store.manager.call<InboxList>(
      'get',
      store.path(`/inbox?status=${status}`),
    )
  ).data.items.map(({ id }) => id);

/** 未処理の申請 */
const requestsOf = ({ store }: Shop) =>
  api.db.store_change_requests.findMany({
    where: { store_id: store.storeId, status: 'pending' },
    select: { id: true, kind: true, after: true },
  });
const decideRequest = (id: string, isApproved: boolean, by = operator) =>
  by(
    'post',
    `/v1/admin/change-requests/${id}/decision`,
    isApproved
      ? { decision: 'approve', note: null }
      : { decision: 'reject', rejectCode: 'other', note: null },
  );
async function decideOnly(shop: Shop, isApproved: boolean): Promise<void> {
  const [request, ...others] = await requestsOf(shop);
  expect(others).toEqual([]);
  expect((await decideRequest(request.id, isApproved)).status).toBe(204);
}
const masterOf = async ({ restaurantId }: Shop) => {
  const [row] = await api.db.$queryRaw<
    { name: string; closed_at: Date | null }[]
  >`SELECT name, closed_at FROM restaurants WHERE id = ${restaurantId}::uuid`;
  return row;
};

/** 運営の一覧。その店舗マスターの報告の ID と理由 */
const queueOf = async ({ restaurantId }: Shop) =>
  (
    await operator<OpsStoreReport[]>('get', '/v1/admin/store-reports?limit=200')
  ).data
    .filter((item) => item.restaurantId === restaurantId)
    .map(({ id, reason }) => [id, reason]);
const decideReport = (id: string, decision: string) =>
  operator('post', `/v1/admin/store-reports/${id}/decision`, { decision });

describe.each([
  ['残っている', true],
  ['無い', false],
])('全期間の一意制約が%s DB での受付', (_, hasConstraint) => {
  beforeAll(() => {
    if (!hasConstraint)
      alterAsOwner(
        'ALTER TABLE restaurant_reports DROP CONSTRAINT uq_restaurant_reports_reporter_target',
      );
  });

  it('未処理の報告がある間は、同じ人の同じ項目を 1 件にする。ほかの人・ほかの項目は受け付ける (番号 11)', async () => {
    const shop = await openShop();
    const me = visitorOf(api);
    const results = await Promise.all([
      report(shop, 'closed', undefined, me),
      report(shop, 'closed', undefined, me),
    ]);
    expect(results.map(({ status }) => status)).toEqual([201, 201]);
    expect(new Set(results.map(({ data }) => data.reportId)).size).toBe(1);
    expect(results.map(({ data }) => data.alreadyReported).toSorted()).toEqual([
      false,
      true,
    ]);
    await reported(shop, 'closed');
    await reported(shop, 'menu', 'から揚げは終了していました', me);
    await reported(shop, 'course', '料理は 6 品でした', me);
  });

  it('「誤りではない」の回答の後、同じ人からは 30 日間受け付けない。ほかの人からは受け付ける (番号 11)', async () => {
    const shop = await openShop();
    const me = visitorOf(api);
    const again = () => report(shop, 'closed', undefined, me);
    const first = await reported(shop, 'closed', undefined, me);
    expect((await answer(shop, first, 'disputed')).status).toBe(200);
    await change(first, { resolved_at: daysAgo(29) });
    expect((await again()).data).toEqual({
      reportId: first,
      status: 'rejected',
      alreadyReported: true,
    });
    await reported(shop, 'closed');
    await change(first, { resolved_at: daysAgo(31) });
    // 制約が残っている間は、受付済みとして、エラーにせずに返す
    expect((await again()).data).toMatchObject({
      alreadyReported: hasConstraint,
      ...(hasConstraint && { reportId: first }),
    });
  });

  it('対応済みの後の再報告は、制約を外した後に受け付ける (番号 11)', async () => {
    const shop = await openShop();
    const me = visitorOf(api);
    const again = () => report(shop, 'menu', '価格が違う', me);
    const first = (await again()).data.reportId;
    await accepted(shop, first);
    const second = await again();
    expect([second.status, second.data.alreadyReported]).toEqual([
      201,
      hasConstraint,
    ]);
    if (!hasConstraint)
      // 最も新しい 1 件と照合する
      expect((await again()).data).toEqual({
        reportId: second.data.reportId,
        status: 'pending',
        alreadyReported: true,
      });
  });

  it('正しい店名の入力は任意とし、営業時間・メニュー・コースでは必須とする (番号 22)', async () => {
    const shop = await openShop();
    expect((await rowOf(await reported(shop, 'name'))).proposed_value).toBe(
      null,
    );
    expect(
      (await rowOf(await reported(shop, 'name', '  '))).proposed_value,
    ).toBe(null);
    for (const field of ['opening_hours', 'menu', 'course'])
      expect((await report(shop, field, ' ')).status).toBe(400);
  });
});

describe('店舗の回答', () => {
  it.each(['opening_hours', 'menu', 'course'])(
    '%s は、店舗の回答だけで完了する。運営の一覧に出さない (番号 10・22)',
    async (field) => {
      const shop = await openShop();
      const [fixed, wrong] = [
        await reported(shop, field, '違います'),
        await reported(shop, field, '違うと思います'),
      ];
      expect(await inboxOf(shop, 'open')).toHaveLength(2);
      expect((await answer(shop, fixed, 'accepted')).data).toMatchObject({
        answer: 'accepted',
        status: 'actioned',
      });
      expect((await answer(shop, wrong, 'disputed')).data).toMatchObject({
        answer: 'disputed',
        status: 'rejected',
      });
      expect((await rowOf(fixed)).resolved_at).not.toBeNull();
      expect(await requestsOf(shop)).toEqual([]);
      expect(await queueOf(shop)).toEqual([]);
      expect(await inboxOf(shop, 'open')).toEqual([]);
      expect(await inboxOf(shop, 'done')).toHaveLength(2);
      // 同じ回答の送信し直しは成功とし、違う回答では上書きしない
      expect((await answer(shop, fixed, 'accepted')).status).toBe(200);
      expect((await answer(shop, fixed, 'disputed')).code).toBe(
        'EDITED_BY_OTHERS',
      );
    },
  );

  it('店名を認めると、変更の申請になり、運営が承認した時点で完了する。申請が残る間は、報告だけを完了にできない (番号 22)', async () => {
    const shop = await openShop();
    const id = await reported(shop, 'name', '新店名');
    await accepted(shop, id);
    expect(await statusOf(id)).toEqual(['pending']);
    expect(await requestsOf(shop)).toMatchObject([
      { kind: 'name', after: { name: '新店名' } },
    ]);
    expect(await queueOf(shop)).toEqual([[id, 'store_accepted']]);
    expect((await decideReport(id, 'actioned')).code).toBe(
      'CHANGE_REQUEST_PENDING',
    );
    expect((await masterOf(shop)).name).not.toBe('新店名');
    await decideOnly(shop, true);
    expect((await masterOf(shop)).name).toBe('新店名');
    expect(await statusOf(id)).toEqual(['actioned']);
    expect(await queueOf(shop)).toEqual([]);
  });

  it('正しい店名の無い報告を認めるときは、店舗が店名を入力する (番号 312・313)', async () => {
    const shop = await openShop();
    const id = await reported(shop, 'name');
    expect((await answer(shop, id, 'accepted')).code).toBe(
      'REPORT_NAME_REQUIRED',
    );
    expect(await requestsOf(shop)).toEqual([]);
    await accepted(shop, id, '店舗が入力した店名');
    await decideOnly(shop, true);
    expect((await masterOf(shop)).name).toBe('店舗が入力した店名');
    expect(await statusOf(id)).toEqual(['actioned']);
  });

  it('店名の無い報告に、店舗が違う店名を入力した場合も、1 件ずつ申請になる。入力した店名は失われない (番号 310・312)', async () => {
    const shop = await openShop();
    const [first, same, second] = [
      await reported(shop, 'name'),
      await reported(shop, 'name'),
      await reported(shop, 'name'),
    ];
    await accepted(shop, first, '新店名 A');
    await accepted(shop, same, '新店名 A');
    await accepted(shop, second, '新店名 B');
    expect(await requestsOf(shop)).toMatchObject([
      { after: { name: '新店名 A' } },
    ]);
    await decideOnly(shop, true);
    expect(await statusOf(first, same, second)).toEqual([
      'actioned',
      'actioned',
      'pending',
    ]);
    expect(await requestsOf(shop)).toMatchObject([
      { after: { name: '新店名 B' } },
    ]);
    // 送信し直しは成功とし、違う店名では上書きしない
    await accepted(shop, second, '新店名 B');
    expect((await answer(shop, second, 'accepted', '新店名 C')).code).toBe(
      'EDITED_BY_OTHERS',
    );
    await decideOnly(shop, true);
    expect((await masterOf(shop)).name).toBe('新店名 B');
    expect(await statusOf(second)).toEqual(['actioned']);
    // お客様の入力とは区別する
    expect((await rowOf(second)).proposed_value).toBeNull();
  });

  it('運営者が替わると、前の運営者が入力した店名も消し、新しい運営者が入力した店名で申請する (番号 312・392)', async () => {
    const before = await openShop();
    const id = await reported(before, 'name');
    await accepted(before, id, '前の運営者の店名');
    const next = await createTestStore(api);
    await api.db.stores.update({
      where: { id: before.store.storeId },
      data: { verification_status: 'unverified' },
    });
    await api.db.stores.update({
      where: { id: next.storeId },
      data: {
        restaurant_id: before.restaurantId,
        verification_status: 'verified',
        verified_at: new Date(),
      },
    });
    const shop = { ...before, store: next };
    expect((await answer(shop, id, 'accepted')).code).toBe(
      'REPORT_NAME_REQUIRED',
    );
    await accepted(shop, id, '新しい店名');
    expect(await requestsOf(shop)).toMatchObject([
      { after: { name: '新しい店名' } },
    ]);
    await decideOnly(shop, true);
    expect(await statusOf(id)).toEqual(['actioned']);
  });

  it('店舗が入力した店名は、運営のメモと別に保存する。運営がメモを書いても残り、店舗にはメモを見せない (番号 312)', async () => {
    const shop = await openShop();
    const id = await reported(shop, 'name');
    await accepted(shop, id, '店舗が入力した店名');
    expect(await rowOf(id)).toMatchObject({
      store_answer_value: '店舗が入力した店名',
      resolution_note: null,
    });
    // 店舗が申請を取り下げると、運営が報告を完了にする
    const [request] = await requestsOf(shop);
    await passSecondFactor(api, shop.store.owner);
    const withdrawn = await shop.store.owner.call(
      'post',
      shop.store.path(`/change-requests/${request.id}/withdraw`),
    );
    expect(withdrawn.status).toBe(204);
    const listed = async (status: string) =>
      (
        await operator<OpsStoreReport[]>(
          'get',
          `/v1/admin/store-reports?status=${status}&limit=200`,
        )
      ).data.find((item) => item.id === id);
    expect(await listed('pending')).toMatchObject({
      storeAnswer: 'accepted',
      storeAnswerValue: '店舗が入力した店名',
      note: null,
    });
    const decided = await operator(
      'post',
      `/v1/admin/store-reports/${id}/decision`,
      { decision: 'rejected', note: '運営のメモ' },
    );
    expect(decided.status).toBe(204);
    expect(await listed('done')).toMatchObject({
      storeAnswerValue: '店舗が入力した店名',
      note: '運営のメモ',
    });
    const seen = await shop.store.manager.call<StoreReportList>(
      'get',
      shop.store.path('/voices/reports'),
    );
    expect(seen.data.reports.map((report) => report.id)).toEqual([id]);
    expect(JSON.stringify(seen.data)).not.toContain('運営のメモ');
  });

  it('店舗が入力した店名を、回答の応答と一覧で返す。お客様が書いた店名とは区別し、運営者が替わると返さない', async () => {
    const shop = await openShop();
    const reportsOf = async ({ store }: { store: TestStore }) =>
      (
        await store.manager.call<StoreReportList>(
          'get',
          store.path('/voices/reports'),
        )
      ).data.reports;
    const [blank, written] = [
      await reported(shop, 'name'),
      await reported(shop, 'name', '店名 A'),
    ];
    expect(await reportsOf(shop)).toMatchObject([
      { id: blank, answeredName: null },
      { id: written, answeredName: null },
    ]);
    expect(
      (await answer(shop, blank, 'accepted', '店舗が入力した店名')).data,
    ).toMatchObject({
      proposedValue: null,
      answeredName: '店舗が入力した店名',
    });
    await accepted(shop, written);
    expect(await reportsOf(shop)).toMatchObject([
      { id: written, proposedValue: '店名 A', answeredName: null },
      { id: blank, proposedValue: null, answeredName: '店舗が入力した店名' },
    ]);

    const next = await createTestStore(api);
    await api.db.stores.update({
      where: { id: shop.store.storeId },
      data: { verification_status: 'unverified' },
    });
    await api.db.stores.update({
      where: { id: next.storeId },
      data: {
        restaurant_id: shop.restaurantId,
        verification_status: 'verified',
        verified_at: new Date(),
      },
    });
    expect(await reportsOf({ store: next })).toMatchObject([
      { id: blank, answer: null, answeredName: null },
      { id: written, answer: null, answeredName: null },
    ]);
  });

  it('違う店名の報告は完了にせず、次の申請を作る。却下した場合も同じ (番号 310・311)', async () => {
    const shop = await openShop();
    const [first, same, second] = [
      await reported(shop, 'name', '店名 A'),
      await reported(shop, 'name', '店名 A'),
      await reported(shop, 'name', '店名 B'),
    ];
    const unanswered = await reported(shop, 'name', '店名 A');
    for (const id of [first, same, second]) await accepted(shop, id);
    expect(await requestsOf(shop)).toMatchObject([
      { after: { name: '店名 A' } },
    ]);
    await decideOnly(shop, false);
    expect(await statusOf(first, same, second, unanswered)).toEqual([
      'rejected',
      'rejected',
      'pending',
      'pending',
    ]);
    expect(await requestsOf(shop)).toMatchObject([
      { after: { name: '店名 B' } },
    ]);
    await decideOnly(shop, true);
    expect((await masterOf(shop)).name).toBe('店名 B');
    expect(await statusOf(second)).toEqual(['actioned']);
    expect(await requestsOf(shop)).toEqual([]);
  });

  it('店舗が出した店名の申請が残っている間に認めた報告は、同じ店名なら完了し、違う店名なら次の申請になる (番号 310)', async () => {
    const shop = await openShop();
    const { store } = shop;
    await passSecondFactor(api, store.owner);
    const own = await store.owner.call('post', store.path('/change-requests'), {
      kind: 'name',
      name: '店舗の申請',
      reason: null,
    });
    expect(own.status).toBe(201);
    const same = await reported(shop, 'name', '店舗の申請');
    const id = await reported(shop, 'name', '報告の店名');
    for (const each of [same, id]) await accepted(shop, each);
    await decideOnly(shop, true);
    expect((await masterOf(shop)).name).toBe('店舗の申請');
    expect(await statusOf(same, id)).toEqual(['actioned', 'pending']);
    expect(await requestsOf(shop)).toMatchObject([
      { after: { name: '報告の店名' } },
    ]);
  });

  it.each([
    ['承認', true],
    ['却下', false],
  ])(
    '住所の変更の%sでは、閉店の報告を完了にしない (番号 307・308)',
    async (_, isApproved) => {
      const shop = await openShop();
      const { store } = shop;
      const id = await reported(shop, 'closed');
      await accepted(shop, id);
      await passSecondFactor(api, store.owner);
      const { data } = await store.owner.call<{ id: string }>(
        'post',
        store.path('/change-requests'),
        { kind: 'location', address: '東京都新宿区', reason: null },
      );
      expect((await decideRequest(data.id, isApproved)).status).toBe(204);
      expect(await statusOf(id)).toEqual(['pending']);
      expect(await masterOf(shop)).toMatchObject({ closed_at: null });
      expect(await queueOf(shop)).toEqual([[id, 'store_accepted']]);
    },
  );

  it('閉店の承認では、ほかの利用者の未回答の報告と、契約の前に届いた報告も完了にする (番号 309・351・371)', async () => {
    const shop = await openShop(false);
    const before = await reported(shop, 'closed');
    await verify(shop);
    const [answered, other, name] = [
      await reported(shop, 'closed'),
      await reported(shop, 'closed'),
      await reported(shop, 'name', '新店名'),
    ];
    await accepted(shop, answered);
    // 契約の前の報告は、担当が空欄のままでも完了にする
    await change(before, { store_id: null });
    await decideOnly(shop, true);
    expect((await masterOf(shop)).closed_at).not.toBeNull();
    expect(await statusOf(before, answered, other, name)).toEqual([
      'actioned',
      'actioned',
      'actioned',
      'pending',
    ]);
    expect(await inboxOf(shop, 'open')).toEqual([name]);
  });

  it('閉店の却下では、認めた報告だけを完了にする。未回答の報告は店舗の回答を待ち、契約の前に届いた報告は運営の一覧に残る (番号 352・372)', async () => {
    const shop = await openShop(false);
    const before = await reported(shop, 'closed');
    await verify(shop);
    const [answered, other] = [
      await reported(shop, 'closed'),
      await reported(shop, 'closed'),
    ];
    await accepted(shop, answered);
    await change(before, { store_id: null });
    await decideOnly(shop, false);
    expect((await masterOf(shop)).closed_at).toBeNull();
    expect(await statusOf(before, answered, other)).toEqual([
      'pending',
      'rejected',
      'pending',
    ]);
    expect(await inboxOf(shop, 'open')).toEqual([other]);
    expect(await queueOf(shop)).toEqual([[before, 'no_store']]);
  });

  it('申請を店舗が取り下げた報告は、運営が直接完了にする', async () => {
    const shop = await openShop();
    const { store } = shop;
    const id = await reported(shop, 'closed');
    await accepted(shop, id);
    const [request] = await requestsOf(shop);
    await passSecondFactor(api, store.owner);
    const withdrawn = await store.owner.call(
      'post',
      store.path(`/change-requests/${request.id}/withdraw`),
    );
    expect(withdrawn.status).toBe(204);
    expect(await queueOf(shop)).toEqual([[id, 'store_accepted']]);
    expect((await decideReport(id, 'rejected')).status).toBe(204);
    expect(await statusOf(id)).toEqual(['rejected']);
  });

  it('契約の前に届いた報告に、一覧を開かなくても回答できる。別の店舗マスターの店舗は回答できない (番号 427・435)', async () => {
    const shop = await openShop(false);
    const id = await reported(shop, 'closed');
    expect((await rowOf(id)).store_id).toBeNull();
    const other = await openShop();
    expect((await answer(other, id, 'accepted')).status).toBe(404);
    expect((await answer(shop, id, 'accepted')).code).toBe(
      'STORE_NOT_VERIFIED',
    );
    await verify(shop);
    await accepted(shop, id);
    expect(await rowOf(id)).toMatchObject({ store_id: shop.store.storeId });
    expect(await requestsOf(other)).toEqual([]);
  });

  it('2 人が同時に違う回答をすると、先の回答だけが残る (番号 22)', async () => {
    const shop = await openShop();
    const id = await reported(shop, 'closed');
    const results = await inOrder(
      api,
      (tx) => lockStoreMedia(tx, shop.store.storeId),
      [() => answer(shop, id, 'accepted'), () => answer(shop, id, 'disputed')],
    );
    expect(results.map(({ status, code }) => [status, code])).toEqual([
      [200, null],
      [409, 'EDITED_BY_OTHERS'],
    ]);
    expect(await rowOf(id)).toMatchObject({
      store_answer: 'accepted',
      status: 'pending',
    });
    expect(await requestsOf(shop)).toHaveLength(1);
  });

  it('店舗の回答と運営の決定が重なると、後の操作を断り、申請だけが残ることはない (番号 22)', async () => {
    for (const isStoreFirst of [true, false]) {
      const shop = await openShop();
      const id = await reported(shop, 'closed');
      await change(id, { created_at: daysAgo(8) });
      const [byStore, byOperator] = [
        () => answer(shop, id, 'accepted'),
        () => decideReport(id, 'rejected'),
      ];
      const results = await inOrder<{ status: number }>(
        api,
        (tx) => lockStoreMedia(tx, shop.store.storeId),
        isStoreFirst ? [byStore, byOperator] : [byOperator, byStore],
      );
      expect(results.map(({ status }) => status)).toEqual([
        isStoreFirst ? 200 : 204,
        409,
      ]);
      expect(await requestsOf(shop)).toHaveLength(isStoreFirst ? 1 : 0);
      expect(await statusOf(id)).toEqual([
        isStoreFirst ? 'pending' : 'rejected',
      ]);
    }
  });

  it('申請の承認と、2 件目の報告の回答が重なっても、報告は必ず完了するか、次の申請になる (番号 22・351)', async () => {
    for (const isApprovalFirst of [true, false]) {
      const shop = await openShop();
      const [first, second] = [
        await reported(shop, 'name', '店名 A'),
        await reported(shop, 'name', '店名 B'),
      ];
      await accepted(shop, first);
      const [request] = await requestsOf(shop);
      const [approve, agree] = [
        () => decideRequest(request.id, true),
        () => answer(shop, second, 'accepted'),
      ];
      const results = await inOrder<{ status: number }>(
        api,
        (tx) => lockStoreMedia(tx, shop.store.storeId),
        isApprovalFirst ? [approve, agree] : [agree, approve],
      );
      expect(results.map(({ status }) => status).toSorted()).toEqual([
        200, 204,
      ]);
      expect(await statusOf(first, second)).toEqual(['actioned', 'pending']);
      expect(await requestsOf(shop)).toMatchObject([
        { after: { name: '店名 B' } },
      ]);
    }
  });
});

describe('運営が対応する報告', () => {
  /** チケットを作成する対象（scripts/restaurant-reports/file_pending_reports.py の SQL を、そのまま流す） */
  const ticketsOf = async ({ restaurantId }: Shop) => {
    const script = readFileSync(
      resolve(
        __dirname,
        '../../../scripts/restaurant-reports/file_pending_reports.py',
      ),
      'utf8',
    );
    const [, sql] = /^PENDING_SQL = """([^"]+)"""/m.exec(script) ?? [];
    const rows = await api.db.$queryRawUnsafe<
      { id: string; restaurant_id: string; is_contracted: boolean }[]
    >(sql.replace('%(limit)s', '1000'));
    return rows
      .filter((row) => row.restaurant_id === restaurantId)
      .map(({ id, is_contracted }) => [id, is_contracted]);
  };

  it('担当の店舗が無い報告・7 日間の未回答・否認から 90 日以内の再報告・解約した店舗だけを出し、同じ時点でチケットの対象にする (番号 10・11・326・327・436)', async () => {
    const [none, contracted, disputed, old, closed, late] = await Promise.all([
      openShop(false),
      openShop(),
      openShop(),
      openShop(),
      openShop(),
      openShop(false),
    ]);
    const expected: [Shop, [string, string][]][] = [];

    expected.push([none, [[await reported(none, 'closed'), 'no_store']]]);

    await reported(contracted, 'closed');
    const overdue = await reported(contracted, 'opening_hours', '定休日が違う');
    await change(overdue, { created_at: daysAgo(8) });
    const nearly = await reported(contracted, 'menu', '価格が違う');
    await change(nearly, { created_at: daysAgo(6) });
    expected.push([contracted, [[overdue, 'no_answer']]]);

    for (const [shop, days] of [
      [disputed, 89],
      [old, 91],
    ] as const) {
      const first = await reported(shop, 'closed');
      expect((await answer(shop, first, 'disputed')).status).toBe(200);
      await change(first, {
        created_at: daysAgo(days + 1),
        store_answered_at: daysAgo(days),
        resolved_at: daysAgo(days),
      });
      const again = await reported(shop, 'closed');
      await reported(shop, 'menu', '別の項目');
      expected.push([shop, days === 89 ? [[again, 'reported_again']] : []]);
      // どちらの場合も、店舗にも知らせる
      expect(await inboxOf(shop, 'open')).toContain(again);
    }

    const left = await reported(closed, 'menu', '価格が違う');
    await api.db.stores.update({
      where: { id: closed.store.storeId },
      data: { status: 'closed', closed_at: new Date() },
    });
    expected.push([closed, [[left, 'store_closed']]]);

    // 契約の前に届いた報告は、店舗が一覧を開くまで、運営が対応する。チケットを作成済みの報告は、その後も運営が続ける
    const unclaimed = await reported(late, 'closed');
    const ticketed = await reported(late, 'menu', '価格が違う');
    await change(ticketed, { github_issue_number: 900_001 });
    await verify(late);
    expected.push([
      late,
      [
        [unclaimed, 'no_store'],
        [ticketed, 'no_store'],
      ],
    ]);

    for (const [shop, rows] of expected) {
      expect(await queueOf(shop)).toEqual(rows);
      // 契約店舗の報告のチケットには、店舗を特定できる情報を書かない（is_contracted）
      expect(await ticketsOf(shop)).toEqual(
        rows
          .filter(([id]) => id !== ticketed)
          .map(([id]) => [id, shop !== none]),
      );
    }
    const { data } = await late.store.manager.call<StoreReportList>(
      'get',
      late.store.path('/voices/reports'),
    );
    expect(data.reports.map(({ id }) => id)).toEqual([unclaimed]);
    expect(await queueOf(late)).toEqual([[ticketed, 'no_store']]);
    expect(await ticketsOf(late)).toEqual([]);
  });

  it('契約していない店舗の報告も、運営が完了にできる。対応済みの一覧では、理由を返さない', async () => {
    const shop = await openShop(false);
    const id = await reported(shop, 'closed');
    expect((await decideReport(id, 'actioned')).status).toBe(204);
    expect((await decideReport(id, 'actioned')).code).toBe('EDITED_BY_OTHERS');
    expect((await decideReport(randomUUID(), 'actioned')).status).toBe(404);
    const { data } = await operator<OpsStoreReport[]>(
      'get',
      '/v1/admin/store-reports?status=done&limit=200',
    );
    expect(data.find((item) => item.id === id)).toMatchObject({
      status: 'actioned',
      reason: null,
    });
  });

  it('運営が完了にした報告は、店舗の受付箱でも対応済みになり、店舗は回答できない', async () => {
    const shop = await openShop();
    const id = await reported(shop, 'menu', '価格が違う');
    expect((await decideReport(id, 'rejected')).status).toBe(204);
    expect(await inboxOf(shop, 'open')).toEqual([]);
    expect((await answer(shop, id, 'accepted')).code).toBe('EDITED_BY_OTHERS');
    const { store } = shop;
    const { data } = await store.manager.call<StoreReportList>(
      'get',
      store.path('/voices/reports'),
    );
    expect(data.reports).toMatchObject([{ answer: null, status: 'rejected' }]);
    const summary = await store.manager.call<{ openReportCount: number }>(
      'get',
      store.path('/voices/summary'),
    );
    expect(summary.data.openReportCount).toBe(0);
  });
});

describe('誤り報告に対応した運営の担当者の記録', () => {
  /** 報告の処理状態と、対応した担当者 */
  const handledOf = (...ids: string[]) =>
    Promise.all(
      ids.map(async (id) => {
        const row = await rowOf(id);
        return [row.status, row.resolved_by];
      }),
    );

  it.each(['actioned', 'rejected'])(
    '運営が一覧から %s にした報告に、担当者を記録する。契約の無い店舗でも記録する',
    async (decision) => {
      const [free, contracted] = [await openShop(false), await openShop()];
      const ids = [
        await reported(free, 'closed'),
        await reported(contracted, 'menu', '価格が違う'),
      ];
      for (const id of ids)
        expect((await decideReport(id, decision)).status).toBe(204);
      expect(await handledOf(...ids)).toEqual([
        [decision, operatorId],
        [decision, operatorId],
      ]);
      // 完了の後の操作は拒否し、記録した担当者を変えない
      const other = await createOperator();
      const again = await other.call(
        'post',
        `/v1/admin/store-reports/${ids[0]}/decision`,
        { decision },
      );
      expect(again.code).toBe('EDITED_BY_OTHERS');
      expect(await handledOf(ids[0])).toEqual([[decision, operatorId]]);
    },
  );

  /** 運営の一覧にある報告 */
  const itemOf = async (id: string, status = 'pending', call = operator) =>
    (
      await call<OpsStoreReport[]>(
        'get',
        `/v1/admin/store-reports?status=${status}&limit=200`,
      )
    ).data.find((item) => item.id === id);

  it('対応済みの一覧に、担当者の氏名と日時を返す。店舗の回答だけで完了した報告と、担当者の記録が無い報告では返さない', async () => {
    const [free, shop] = [await openShop(false), await openShop()];
    const user = createTestUser();
    await api.db.operators.create({
      data: { user_id: user.userId, role: 'support' },
    });
    await passSecondFactor(api, user);
    const call = api.caller({ authorization: `Bearer ${user.token}` });
    const [named, old, byStore] = [
      await reported(free, 'closed'),
      await reported(free, 'menu', '価格が違う'),
      await reported(shop, 'menu', '価格が違う'),
    ];
    for (const id of [named, old]) {
      const decided = await call(
        'post',
        `/v1/admin/store-reports/${id}/decision`,
        { decision: 'actioned' },
      );
      expect(decided.status).toBe(204);
    }
    await change(old, { resolved_by: null });
    await accepted(shop, byStore);
    const { resolved_at } = await rowOf(named);
    // 氏名の登録が無い担当者は、日時だけを返す
    expect(await itemOf(named, 'done')).toMatchObject({
      resolvedMs: resolved_at!.getTime(),
      resolvedByName: null,
    });
    await nameTestUser(api, user.userId, '表示名');
    expect((await itemOf(named, 'done'))?.resolvedByName).toBe('表示名');
    await api.db.members.create({
      data: {
        organization_id: shop.store.organizationId,
        user_id: user.userId,
        display_name: '山田 太郎',
      },
    });
    expect((await itemOf(named, 'done'))?.resolvedByName).toBe('山田 太郎');
    for (const id of [old, byStore])
      expect(await itemOf(id, 'done')).toMatchObject({
        status: 'actioned',
        resolvedMs: null,
        resolvedByName: null,
      });
    // 店舗の画面には、担当者を返さない
    const own = await shop.store.owner.call(
      'get',
      shop.store.path('/voices/reports'),
    );
    expect(JSON.stringify(own.body)).not.toContain('山田 太郎');
  });

  it('店舗が認めた店名・閉店は、申請が未処理の間だけ、申請の画面で処理することを示す', async () => {
    const shop = await openShop();
    const { store } = shop;
    const [name, closed] = [
      await reported(shop, 'name'),
      await reported(shop, 'closed'),
    ];
    await accepted(shop, name, '店舗が入力した店名');
    await accepted(shop, closed);
    expect(await itemOf(name)).toMatchObject({
      reason: 'store_accepted',
      isRequested: true,
      storeAnswer: 'accepted',
      storeAnswerValue: '店舗が入力した店名',
    });
    const requests = await requestsOf(shop);
    await passSecondFactor(api, store.owner);
    const withdrawn = await store.owner.call(
      'post',
      store.path(
        `/change-requests/${requests.find(({ kind }) => kind === 'closure')?.id}/withdraw`,
      ),
    );
    expect(withdrawn.status).toBe(204);
    expect((await itemOf(closed))?.isRequested).toBe(false);
    expect((await itemOf(name))?.isRequested).toBe(true);
    expect((await decideReport(name, 'actioned')).code).toBe(
      'CHANGE_REQUEST_PENDING',
    );
    expect((await decideReport(closed, 'actioned')).status).toBe(204);
  });

  it('同じ利用者による同じ項目の再度の報告には、前回の結果を返す。報告者を特定できる値は返さない', async () => {
    const shop = await openShop(false);
    const reader = await createReader(api);
    const again = (field: string) =>
      reported(shop, field, '価格が違う', reader.call);
    const first = await again('menu');
    expect((await decideReport(first, 'actioned')).status).toBe(204);
    const [second, other, another] = [
      await again('menu'),
      await again('course'),
      await reported(shop, 'menu', '価格が違う'),
    ];
    const item = await itemOf(second);
    expect(item?.previousStatus).toBe('actioned');
    for (const id of [other, another])
      expect((await itemOf(id))?.previousStatus).toBeNull();
    expect((await itemOf(first, 'done'))?.previousStatus).toBeNull();
    const { reporter_user_id } = await rowOf(second);
    expect(JSON.stringify(item)).not.toContain(reporter_user_id);
  });

  it('閉店として表示している店舗の報告であることを示す', async () => {
    const shop = await openShop();
    const closed = await reported(shop, 'closed');
    await accepted(shop, closed);
    const menu = await reported(shop, 'menu', '価格が違う');
    await change(menu, { created_at: daysAgo(8) });
    expect((await itemOf(menu))?.isShownClosed).toBe(false);
    await decideOnly(shop, true);
    expect(await itemOf(menu)).toMatchObject({
      reason: 'store_closed',
      isShownClosed: true,
    });
  });

  it.each([
    ['承認', true, 'actioned'],
    ['却下', false, 'rejected'],
  ] as const)(
    '変更の申請の%sで完了した報告に、申請を処理した担当者を記録する。次の申請の報告には記録しない (番号 310・311)',
    async (_, isApproved, status) => {
      const shop = await openShop();
      const [first, same, next] = [
        await reported(shop, 'name', '店名 A'),
        await reported(shop, 'name', '店名 A'),
        await reported(shop, 'name', '店名 B'),
      ];
      for (const id of [first, same, next]) await accepted(shop, id);
      const [request] = await requestsOf(shop);
      const { call, userId } = await createOperator();
      const decided = await decideRequest(request.id, isApproved, call);
      expect(decided.status).toBe(204);
      expect(await handledOf(first, same, next)).toEqual([
        [status, userId],
        [status, userId],
        ['pending', null],
      ]);
      // 次の申請を別の担当者が処理しても、先に完了した報告の担当者は変わらない
      await decideOnly(shop, true);
      expect(await handledOf(first, next)).toEqual([
        [status, userId],
        ['actioned', operatorId],
      ]);
    },
  );

  it('閉店の承認で同時に完了した、未回答の報告と契約の前に届いた報告にも、担当者を記録する (番号 309・371)', async () => {
    const shop = await openShop(false);
    const before = await reported(shop, 'closed');
    await verify(shop);
    const [answered, other] = [
      await reported(shop, 'closed'),
      await reported(shop, 'closed'),
    ];
    await accepted(shop, answered);
    await change(before, { store_id: null });
    await decideOnly(shop, true);
    expect(await handledOf(before, answered, other)).toEqual([
      ['actioned', operatorId],
      ['actioned', operatorId],
      ['actioned', operatorId],
    ]);
  });

  it('店舗の回答だけで完了した報告には、担当者を記録しない (番号 22)', async () => {
    const shop = await openShop();
    const [fixed, wrong] = [
      await reported(shop, 'menu', '違います'),
      await reported(shop, 'menu', '違うと思います'),
    ];
    await accepted(shop, fixed);
    expect((await answer(shop, wrong, 'disputed')).status).toBe(200);
    expect(await handledOf(fixed, wrong)).toEqual([
      ['actioned', null],
      ['rejected', null],
    ]);
  });
});
