import { randomUUID } from 'node:crypto';
import type { InboxList } from '@shared/contracts/inbox';
import type { ReservationChanges } from '@shared/domain/ledger/commands';
import { LedgerWriter, OutboxDispatcher } from '../../src/core/ledger';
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

// #2393 まとめる処理が予約を読んでから書き込むまでの間に、担当者が同じ予約を保存する
describe('予約をまとめる途中で、店舗が予約を変更する', () => {
  afterEach(() => jest.restoreAllMocks());
  /** まとめる処理が `type` の操作を書き込む直前に、1 回だけ `work` を行う */
  const before = (type: string, work: () => Promise<unknown>) => {
    const writer = api.get(LedgerWriter);
    const write = writer.write.bind(writer);
    let isDone = false;
    jest.spyOn(writer, 'write').mockImplementation(async (input) => {
      if (!isDone && input.command.type === type) {
        isDone = true;
        await work();
      }
      return write(input);
    });
    return () => isDone;
  };
  const merge = async () => {
    const { first, second, item } = await bookTwice();
    // 顧客の自動の結び付けが終わるまで待つ
    await api.get(OutboxDispatcher).drain();
    const body = {
      keepId: first.id,
      dropId: second.id,
      requestId: randomUUID(),
    };
    const send = () =>
      store.staff.call('post', store.path(`/inbox/${item.id}/merge`), body);
    return { first, second, item, send };
  };
  const edit = (id: string, changes: ReservationChanges) =>
    submit({ type: 'reservation.update', id, changes });
  const openIds = async () => (await list()).items.map(({ id }) => id);

  it('残す予約を店舗が先に保存したら、まとめずに確認を求める。確認した後の送り直しでは、店舗の内容に足してまとめる', async () => {
    const { first, second, item, send } = await merge();
    const isMixed = before('reservation.update', () =>
      edit(first.id, { guestRequest: '個室を希望', allergies: ['そば'] }),
    );
    const refused = await send();
    expect(isMixed()).toBe(true);
    expect([refused.status, refused.code]).toEqual([409, 'EDITED_BY_OTHERS']);
    const { reservations } = await store.readLedger();
    expect(reservations[first.id]).toMatchObject({
      guestRequest: '個室を希望',
      allergies: ['そば'],
    });
    expect(reservations[second.id].status).toBe('confirmed');
    expect(await openIds()).toContain(item.id);

    expect((await send()).status).toBe(204);
    const after = await store.readLedger();
    expect(after.reservations[first.id]).toMatchObject({
      guestRequest: '個室を希望\n窓側',
      allergies: ['そば', 'えび'],
    });
    expect(after.reservations[second.id].status).toBe('cancelled');
    expect(await openIds()).not.toContain(item.id);
  });

  it.each([
    ['書き足す前に', 'reservation.update'],
    ['書き足してからキャンセルする前に', 'reservation.action'],
  ])('キャンセルする予約に、%s店舗が加えた内容を失わない', async (_, type) => {
    const { first, second, send } = await merge();
    const isMixed = before(type, () =>
      edit(second.id, { allergies: ['えび', 'かに'] }),
    );
    const refused = await send();
    expect(isMixed()).toBe(true);
    expect([refused.status, refused.code]).toEqual([409, 'EDITED_BY_OTHERS']);
    expect((await store.readLedger()).reservations[second.id]).toMatchObject({
      status: 'confirmed',
      allergies: ['えび', 'かに'],
    });
    expect((await send()).status).toBe(204);
    const { reservations } = await store.readLedger();
    expect(reservations[first.id].allergies).toEqual(['えび', 'かに']);
    expect(reservations[second.id].status).toBe('cancelled');
  });

  it('残す予約を店舗が先にキャンセルしたら、もう一方をキャンセルしない', async () => {
    const { first, second, send } = await merge();
    const isMixed = before('reservation.action', () =>
      submit({
        type: 'reservation.action',
        id: first.id,
        action: 'cancel',
        cancelledBy: 'guest',
      }),
    );
    expect((await send()).code).toBe('EDITED_BY_OTHERS');
    expect(isMixed()).toBe(true);
    const { reservations } = await store.readLedger();
    expect(reservations[first.id].status).toBe('cancelled');
    expect(reservations[second.id].status).toBe('confirmed');
  });

  it('顧客の自動の結び付けが先に済んだだけなら、そのまままとめる', async () => {
    const { first, second, send } = await merge();
    const isMixed = before('reservation.update', async () => {
      const guestId = (await store.readLedger()).reservations[first.id].guestId;
      await api.get(LedgerWriter).write({
        storeId: store.storeId,
        mutationId: randomUUID(),
        serviceDate: DATE,
        command: {
          type: 'reservation.update',
          id: first.id,
          changes: { guestId: null },
        },
        channel: 'staff',
        actor: { kind: 'system', job: 'guest_link' },
      });
      expect(guestId).not.toBeNull();
    });
    expect((await send()).status).toBe(204);
    expect(isMixed()).toBe(true);
    const { reservations } = await store.readLedger();
    expect(reservations[second.id].status).toBe('cancelled');
  });
});
