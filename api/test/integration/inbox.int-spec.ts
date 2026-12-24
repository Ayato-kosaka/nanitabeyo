import { randomUUID } from 'node:crypto';
import type { InboxList } from '@shared/contracts/inbox';
import { LedgerWriter } from '../../src/core/ledger';
import { startTestApi, type TestApi } from './support/api';
import { createTestStore, DATE, type TestStore } from './support/store';

let api: TestApi;
let store: TestStore;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
beforeEach(async () => {
  store = await createTestStore(api, { tables: 12 });
});

const PHONE = '+819011112222';
const list = async (query = '', call = store.manager.call) =>
  (await call<InboxList>('get', store.path(`/inbox${query}`))).data;
const submit = async (command: Parameters<TestStore['mutation']>[0]) => {
  const reply = await store.manager.call(
    'post',
    store.path('/mutations'),
    store.mutation(command),
  );
  expect(reply.data.results[0].reason).toBeNull();
};
/** 同じ電話の予約を 2 件。受信箱に «二重かもしれません» が 1 件入る */
async function bookTwice() {
  const first = store.newReservation({
    details: { guestName: '山田 花子', guestPhoneE164: PHONE },
  });
  const second = store.newReservation({
    startMs: store.at(19),
    details: {
      guestName: '山田',
      guestPhoneE164: PHONE,
      allergies: ['えび'],
      guestRequest: '窓側',
    },
  });
  await submit(first);
  // 店の人が入れるときは、その場で気づける。受信箱に出るのは外から入ったとき
  const result = await api.get(LedgerWriter).write({
    storeId: store.storeId,
    mutationId: randomUUID(),
    serviceDate: DATE,
    command: { ...second, source: 'store_page' },
    channel: 'web',
    actor: { kind: 'guest', userId: null },
  });
  expect(result.reason).toBeNull();
  const { items } = await list('?kind=duplicate');
  return { first, second, item: items[0] };
}

describe('受信箱', () => {
  it('予約の要約と相手が付き、権限の無い人には連絡先と要望を伏せる', async () => {
    const { first, second } = await bookTwice();
    const { items, openCounts } = await list();
    expect(openCounts).toMatchObject({ duplicate: 1 });
    expect(items[0]).toMatchObject({
      kind: 'duplicate',
      status: 'open',
      assignee: null,
      reservation: {
        id: second.id,
        serviceDate: DATE,
        guestName: '山田',
        guestPhoneE164: PHONE,
        allergies: ['えび'],
        tables: [expect.stringMatching(/^T\d+$/)],
      },
      others: [{ id: first.id, guestName: '山田 花子' }],
    });
    const { items: seen } = await list('', store.viewer.call);
    expect(seen[0].reservation).toMatchObject({
      guestName: '山田',
      guestPhoneE164: null,
      guestRequest: null,
      allergies: [],
    });
    const other = await createTestStore(api);
    expect((await other.owner.call('get', store.path('/inbox'))).status).toBe(
      404,
    );
  });

  it('見たものは «済み» へ移り、だれが見たかが残る', async () => {
    const { item } = await bookTwice();
    await submit({ type: 'inbox.resolve', id: item.id });
    expect((await list()).items.map(({ id }) => id)).not.toContain(item.id);
    const { items } = await list('?status=done');
    expect(items).toMatchObject([{ id: item.id, handledName: 'managerの人' }]);
  });

  it('続きを読むと、抜けも重なりも無い', async () => {
    for (let i = 0; i < 5; i++) await bookTwice();
    const seen: string[] = [];
    for (let cursor = ''; ; ) {
      const page = await list(`?limit=2${cursor && `&cursor=${cursor}`}`);
      seen.push(...page.items.map(({ id }) => id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    const total = Object.values((await list()).openCounts);
    expect(seen).toHaveLength(total.reduce((sum, count) => sum + count, 0));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('担当を決められる。ほかの店のスタッフ・閲覧だけの人は断る', async () => {
    const { item } = await bookTwice();
    const path = store.path(`/inbox/${item.id}/assignee`);
    const staffId = store.device.staff.id;
    expect((await store.staff.call('put', path, { staffId })).status).toBe(204);
    expect((await list(`?assigneeStaffId=${staffId}`)).items).toMatchObject([
      { assignee: { id: staffId, name: 'ホール' } },
    ]);
    const other = await createTestStore(api);
    const refused = [
      await store.staff.call('put', path, { staffId: other.device.staff.id }),
      await store.viewer.call('put', path, { staffId: null }),
    ];
    expect(refused.map(({ status }) => status)).toEqual([404, 403]);
  });

  it('二重の予約を 1 件にすると、情報が残すほうに集まる。押し直しても同じ', async () => {
    const { first, second, item } = await bookTwice();
    const body = {
      keepId: first.id,
      dropId: second.id,
      requestId: randomUUID(),
    };
    const path = store.path(`/inbox/${item.id}/merge`);
    for (let i = 0; i < 2; i++) {
      expect((await store.staff.call('post', path, body)).status).toBe(204);
    }
    const { reservations, inbox } = await store.readLedger();
    expect(reservations[first.id]).toMatchObject({
      status: 'confirmed',
      guestName: '山田 花子',
      allergies: ['えび'],
      guestRequest: '窓側',
    });
    expect(reservations[second.id]).toMatchObject({
      status: 'cancelled',
      cancelReason: 'merged_duplicate',
    });
    expect(
      Object.values(inbox).filter(({ status }) => status === 'open'),
    ).toEqual([]);
    // 残した予約の客に «取り消されました» を送らない
    const planned = await api.db.outbox.count({
      where: {
        store_id: store.storeId,
        topic: 'message.sync',
        status: 'pending',
        coalesce_key: second.id,
      },
    });
    expect(planned).toBe(0);
  });

  it('お金の動いた予約・来店した予約は、まとめずに断る', async () => {
    const { first, second, item } = await bookTwice();
    const merge = () =>
      store.staff.call('post', store.path(`/inbox/${item.id}/merge`), {
        keepId: first.id,
        dropId: second.id,
        requestId: randomUUID(),
      });
    await api.db
      .$executeRaw`UPDATE booking.reservations SET payment_status = 'card_saved' WHERE id = ${second.id}::uuid`;
    expect((await merge()).code).toBe('RESERVATION_NOT_MERGEABLE');
    await api.db
      .$executeRaw`UPDATE booking.reservations SET payment_status = 'none', status = 'no_show' WHERE id = ${second.id}::uuid`;
    expect((await merge()).code).toBe('RESERVATION_NOT_MERGEABLE');
  });
});
