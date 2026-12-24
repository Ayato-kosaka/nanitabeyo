import { randomUUID } from 'node:crypto';
import type { MutationsResult } from '@shared/contracts/ledger';
import { LedgerClock } from '../../src/core/ledger';
import { startTestApi, type Caller, type TestApi } from './support/api';
import { createTestStore, DATE, type TestStore } from './support/store';

let api: TestApi;
let store: TestStore;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
afterEach(() => jest.restoreAllMocks());

const MINUTE = 60_000;
/** 予約の当日の 18 時。ここを «いま» にする */
const now = () => store.at(18);
const settings = (data: object) =>
  api.db.store_settings.update({ where: { store_id: store.storeId }, data });
const device = (seenMinutesAgo: number, atMs = now(), pendingCount = 0) =>
  api.db.devices.update({
    where: { id: store.device.id },
    data: {
      last_seen_at: new Date(atMs - seenMinutesAgo * MINUTE),
      pending_count: pendingCount,
    },
  });
const watch = (atMs: number) => api.get(LedgerClock).runAll(atMs);
const notices = () =>
  api.db.inbox_items.findMany({
    where: { store_id: store.storeId, kind: 'web_guard' },
    orderBy: { created_at: 'asc' },
  });

let visitor = 0;
/** 客がネットで、当日の 20 時を取ろうとする。取れたら手放す。返すのは «取れた» か断りの code */
async function tryOnline(atMs: number): Promise<string> {
  const guest: Caller = api.caller({
    'x-forwarded-for': `198.51.100.${++visitor}`,
  });
  const clock = jest.spyOn(Date, 'now').mockReturnValue(atMs);
  try {
    const held = await guest<{ token: string }>(
      'post',
      `/v1/restaurants/${store.storeId}/booking/holds`,
      { id: randomUUID(), startMs: store.at(20), partySize: 2 },
    );
    if (held.status !== 201) return held.code ?? String(held.status);
    await guest('delete', `/v1/booking/${held.data.token}/hold`);
    return 'ok';
  } finally {
    clock.mockRestore();
  }
}

beforeEach(async () => {
  store = await createTestStore(api, { isDemo: true });
  // T1・T2・C1 の 3 卓のうち 2 卓を電話で埋め、20 時は残り 1 卓
  for (const name of ['客1', '客2']) {
    const reply = await store.staff.call<MutationsResult>(
      'post',
      store.path('/mutations'),
      store.mutation(
        store.newReservation({
          startMs: store.at(20),
          details: { guestName: name },
        }),
      ),
    );
    expect(reply.data.results[0].code).toBe('ok');
  }
});

describe('店の端末がすべて切れたとき', () => {
  it('残り 1 卓をネットに出さず、受信箱に 1 件。戻っても、未送信が片付くまで続ける', async () => {
    await device(4);
    expect(await tryOnline(now())).toBe('ok');
    await watch(now());
    expect(await notices()).toEqual([]);

    await device(6);
    expect(await tryOnline(now())).not.toBe('ok');
    // 定期の処理が同時に 3 つ走っても 1 件
    await Promise.all([watch(now()), watch(now()), watch(now())]);
    expect(await notices()).toEqual([
      expect.objectContaining({
        status: 'open',
        payload: {
          code: 'devices_offline_keep_last',
          sinceMs: now() - 6 * MINUTE,
          keepTables: 1,
          backMs: null,
        },
      }),
    ]);

    // 戻った。まだ送っていない操作が 2 件ある
    const back = now() + 10 * MINUTE;
    await device(0, back, 2);
    await watch(back);
    expect(await tryOnline(back)).not.toBe('ok');
    await device(0, back + 2 * MINUTE, 2);
    await watch(back + 2 * MINUTE);
    expect(await tryOnline(back + 2 * MINUTE)).not.toBe('ok');

    await device(0, back + 3 * MINUTE, 0);
    await watch(back + 3 * MINUTE);
    expect(
      (await notices()).map((row) => [row.status, row.handled_name]),
    ).toEqual([['done', null]]);
    expect(await tryOnline(back + 3 * MINUTE)).toBe('ok');

    // 端末はほかの知らせと同じく /changes で受け取る
    const { inbox } = await store.readLedger();
    expect(
      Object.values(inbox).filter((item) => item.kind === 'web_guard'),
    ).toEqual([expect.objectContaining({ status: 'done', handledName: null })]);
  });

  it('店長が確認済みにした切断は、もう知らせない。次に切れたら、また知らせる', async () => {
    await device(6);
    await watch(now());
    const [notice] = await notices();
    const done = await store.manager.call<MutationsResult>(
      'post',
      store.path('/mutations'),
      store.mutation({ type: 'inbox.resolve', id: notice.id }),
    );
    expect(done.data.results[0].code).toBe('ok');
    await watch(now() + MINUTE);
    expect(await notices()).toHaveLength(1);
    // 確認済みにしても、切れている間は控えたまま
    expect(await tryOnline(now() + MINUTE)).not.toBe('ok');

    const later = now() + 60 * MINUTE;
    await device(6, later);
    await watch(later);
    expect((await notices()).map((row) => row.status)).toEqual([
      'done',
      'open',
    ]);
  });

  it('«知らせるだけ» の店は受け続け、«当日を止める» の店は空いていても断る', async () => {
    await device(6);
    await settings({ offline_web_guard: 'notify' });
    await watch(now());
    expect(await tryOnline(now())).toBe('ok');
    expect(await notices()).toEqual([
      expect.objectContaining({
        payload: expect.objectContaining({ code: 'devices_offline_notify' }),
      }),
    ]);

    await settings({ offline_web_guard: 'pause_same_day' });
    await api.db.reservations.updateMany({
      where: { store_id: store.storeId },
      data: { status: 'cancelled' },
    });
    expect(await tryOnline(now())).not.toBe('ok');
  });

  it('閉店後・臨時休業の日に端末を消しても、知らせない', async () => {
    const night = store.at(23, 30);
    await device(20, night);
    await watch(night);
    await api.db.calendar_overrides.create({
      data: {
        store_id: store.storeId,
        service_date: new Date(DATE),
        kind: 'closed',
      },
    });
    await device(6);
    await watch(now());
    expect(await notices()).toEqual([]);
  });
});
