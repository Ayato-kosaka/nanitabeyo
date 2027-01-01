import { randomUUID } from 'node:crypto';
import type {
  ChannelConnection,
  ChannelOverview,
  PracticeSite,
  PracticeSiteInput,
} from '@shared/contracts/channels';
import { OutboxDispatcher } from '../../src/core/ledger';
import { ChannelInboundService } from '../../src/v1/business/channels/channel-inbound.service';
import {
  ChannelOutboundService,
  DOWN_NOTICE_MS,
} from '../../src/v1/business/channels/channel-outbound.service';
import { ChannelReconcileService } from '../../src/v1/business/channels/channel-reconcile.service';
import { PracticeSiteAdapter } from '../../src/v1/mock/site-controller/practice-site.adapter';
import { startTestApi, type TestApi } from './support/api';
import {
  createTestStore,
  passSecondFactor,
  type TestStore,
} from './support/store';

let api: TestApi;
let store: TestStore;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
beforeEach(async () => {
  store = await createTestStore(api, { isDemo: true });
  await passSecondFactor(api, store.owner);
  await store.owner.call('post', store.path('/channels/site-controller'), {
    adapter: 'practice',
  });
  await settle();
});

async function settle() {
  for (let i = 0; i < 6; i++) {
    await api.db
      .$executeRaw`UPDATE booking.outbox SET next_attempt_at = now() WHERE status = 'pending' AND store_id = ${store.storeId}::uuid`;
    if ((await api.get(OutboxDispatcher).drain()) === 0) return;
  }
}
const act = async (input: Partial<PracticeSiteInput>) => {
  const reply = await store.staff.call<PracticeSite>(
    'post',
    store.path('/channels/practice-site'),
    input,
  );
  expect(reply.status).toBe(200);
  return reply.data;
};
const book = async (extra: object = {}) => {
  const { bookings } = await act({
    type: 'book',
    startMs: store.at(18),
    partySize: 2,
    guestName: '見本 太郎',
    ...extra,
  });
  return bookings[0];
};
const connection = async (): Promise<ChannelConnection> =>
  (await store.owner.call<ChannelOverview>('get', store.path('/channels'))).data
    .siteController!;
const check = async () => {
  const reply = await store.staff.call<ChannelOverview>(
    'post',
    store.path('/channels/site-controller/check'),
  );
  expect([reply.status, reply.code]).toEqual([200, null]);
  return reply.data.siteController!.lastCheck!;
};
const reservations = async () =>
  Object.values((await store.readLedger()).reservations);
const inboxOf = async (code: string) =>
  api.db.inbox_items.findMany({
    where: {
      store_id: store.storeId,
      payload: { path: ['code'], equals: code },
    },
    orderBy: { created_at: 'asc' },
  });
const submit = async (...args: Parameters<TestStore['mutation']>) => {
  const reply = await store.manager.call(
    'post',
    store.path('/mutations'),
    store.mutation(...args),
  );
  expect(reply.data.results[0].reason).toBeNull();
};
/** サイトへ送る控えが失われた */
const forgetStatuses = () =>
  api.db
    .$executeRaw`DELETE FROM booking.outbox WHERE store_id = ${store.storeId}::uuid AND topic = 'channel.status'`;
const cancelWithoutTelling = async (id: string) => {
  await submit({ type: 'reservation.action', id, action: 'cancel' });
  await forgetStatuses();
  await age();
};
/** 照合は «いま動いたばかり» の予約を比べない。少し前に動いたことにする */
const age = () =>
  api.db
    .$executeRaw`UPDATE booking.reservations SET updated_at = updated_at - interval '5 minutes' WHERE store_id = ${store.storeId}::uuid`;

describe('予約の照合', () => {
  it('届かなかった予約・変更・取消を、照合が台帳に入れる', async () => {
    const lost = await book({ isLost: true });
    expect(await reservations()).toEqual([]);
    expect(await check()).toMatchObject({
      siteCount: 1,
      ledgerCount: 1,
      recovered: 1,
      mismatchCount: 0,
    });
    expect(await reservations()).toMatchObject([
      { status: 'confirmed', externalId: lost.externalId, partySize: 2 },
    ]);
    await act({
      type: 'change',
      externalId: lost.externalId,
      partySize: 4,
      isLost: true,
    });
    expect(await check()).toMatchObject({ recovered: 1, mismatchCount: 0 });
    expect(await reservations()).toMatchObject([{ partySize: 4 }]);
    await act({ type: 'cancel', externalId: lost.externalId, isLost: true });
    expect(await check()).toMatchObject({
      siteCount: 0,
      ledgerCount: 0,
      recovered: 1,
      mismatchCount: 0,
    });
    expect(await reservations()).toMatchObject([
      { status: 'cancelled', cancelledBy: 'media' },
    ]);
    // 2 回目は何も起きない
    expect(await check()).toMatchObject({ recovered: 0, mismatchCount: 0 });
    expect(await inboxOf('channel_mismatch')).toEqual([]);
  });

  it('サイトに伝わっていない店の取消は送り直し、それで直れば知らせない', async () => {
    const booking = await book();
    await submit({
      type: 'reservation.action',
      id: booking.reservationId!,
      action: 'cancel',
    });
    // まだ送る前の変更は、不一致に数えない
    await age();
    expect(await check()).toMatchObject({ resent: 0, mismatchCount: 0 });
    await forgetStatuses();
    expect(await check()).toMatchObject({ resent: 1, mismatchCount: 0 });
    await settle();
    expect(await check()).toMatchObject({
      siteCount: 0,
      resent: 0,
      mismatchCount: 0,
    });
    expect(await inboxOf('channel_mismatch')).toEqual([]);
  });

  it('直らない不一致は受信箱に 1 件だけ出し、解消したら閉じる', async () => {
    const booking = await book();
    await api.db
      .$executeRaw`UPDATE booking.reservations SET external_id = 'P-UNKNOWN' WHERE id = ${booking.reservationId}::uuid`;
    await age();
    // 練習のサイトの控えは、受け取った通知そのもの。サイトでは取消済み、という姿にする
    await api.db.$executeRaw`
      INSERT INTO booking.inbound_events (connection_id, event_id, topic, payload, status)
      SELECT e.connection_id, 'unknown', e.topic, e.payload || '{"externalId":"P-UNKNOWN","status":"cancelled"}'::jsonb, e.status
      FROM booking.inbound_events e WHERE e.payload->>'externalId' = ${booking.externalId} LIMIT 1`;
    const found = await check();
    expect(found.mismatches).toHaveLength(2);
    expect(found.mismatches).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'missing',
          externalId: booking.externalId,
          reservationId: null,
        }),
        expect.objectContaining({
          kind: 'extra',
          externalId: 'P-UNKNOWN',
          reservationId: booking.reservationId,
          startMs: store.at(18),
          partySize: 2,
        }),
      ]),
    );
    await check();
    const [item, ...others] = await inboxOf('channel_mismatch');
    expect(others).toEqual([]);
    expect(item).toMatchObject({
      status: 'open',
      kind: 'correction',
      payload: { siteCount: 1, ledgerCount: 1, mismatchCount: 2 },
    });
    // 確認済みにしたら、同じ不一致では出し直さない
    await submit({ type: 'inbox.resolve', id: item.id });
    await check();
    expect(await inboxOf('channel_mismatch')).toMatchObject([
      { status: 'done' },
    ]);
    await submit({ type: 'inbox.reopen', id: item.id });
    await api.db
      .$executeRaw`UPDATE booking.reservations SET external_id = ${booking.externalId} WHERE id = ${booking.reservationId}::uuid`;
    expect(await check()).toMatchObject({ mismatchCount: 0 });
    expect(await inboxOf('channel_mismatch')).toMatchObject([
      { status: 'done' },
    ]);
  });

  // #2366 まだ台帳に入れていない変更を «店の変更が伝わっていない» と取り違えると、変更前の人数をサイトへ送ってしまう
  it('取り込み待ちの通知がある予約は、照合で前の人数をサイトへ送らない', async () => {
    const booking = await book();
    const stop = jest
      .spyOn(api.get(ChannelInboundService), 'process')
      .mockRejectedValueOnce(new Error('crash'));
    await store.staff.call('post', store.path('/channels/practice-site'), {
      type: 'change',
      externalId: booking.externalId,
      partySize: 4,
    });
    stop.mockRestore();
    await age();
    expect(await check()).toMatchObject({ resent: 0, mismatchCount: 0 });
    await settle();
    expect(await reservations()).toMatchObject([{ partySize: 4 }]);
    await age();
    expect(await check()).toMatchObject({ resent: 0, mismatchCount: 0 });
  });

  describe('再試行が終わっても、台帳に入らなかった通知が残っている', () => {
    let booking: Awaited<ReturnType<typeof book>>;
    beforeEach(async () => {
      booking = await book();
      const stop = jest
        .spyOn(api.get(ChannelInboundService), 'process')
        .mockRejectedValueOnce(new Error('crash'));
      await store.staff.call('post', store.path('/channels/practice-site'), {
        type: 'change',
        externalId: booking.externalId,
        partySize: 4,
      });
      stop.mockRestore();
      await api.db.$executeRaw`
        UPDATE booking.outbox SET status = 'failed', attempts = 10
        WHERE store_id = ${store.storeId}::uuid AND topic = 'channel.inbound' AND payload->>'id' IN (
          SELECT id::text FROM booking.inbound_events WHERE status = 'received')`;
      await age();
    });

    it('サイトへ送り直さず、受信箱に 1 件だけ出す', async () => {
      const found = {
        resent: 0,
        mismatchCount: 1,
        mismatches: [{ externalId: booking.externalId, partySize: 4 }],
      };
      expect(await check()).toMatchObject(found);
      await settle();
      expect(await check()).toMatchObject(found);
      expect(await inboxOf('channel_mismatch')).toMatchObject([
        { status: 'open' },
      ]);
      // 店の人が台帳を直すと、知らせは閉じる
      await submit({
        type: 'reservation.update',
        id: booking.reservationId!,
        changes: { partySize: 4 },
        override: 'サイトの管理画面で確かめた',
      });
      await settle();
      await age();
      expect(await check()).toMatchObject({ resent: 0, mismatchCount: 0 });
      expect(await inboxOf('channel_mismatch')).toMatchObject([
        { status: 'done' },
      ]);
    });

    it('店の変更の送信が待っている間も、知らせを閉じない', async () => {
      expect(await check()).toMatchObject({ mismatchCount: 1 });
      const stop = jest
        .spyOn(api.get(ChannelInboundService), 'process')
        .mockRejectedValue(new Error('crash'));
      await submit({
        type: 'reservation.update',
        id: booking.reservationId!,
        changes: { startMs: store.at(19) },
        override: '電話で聞いた',
      });
      await settle();
      await age();
      expect(await check()).toMatchObject({ resent: 0, mismatchCount: 1 });
      expect(await inboxOf('channel_mismatch')).toMatchObject([
        { status: 'open' },
      ]);
      // 通知が入るようになれば、両方の変更がサイトにも台帳にも残る
      stop.mockRestore();
      await settle();
      await age();
      expect(await check()).toMatchObject({ resent: 0, mismatchCount: 0 });
      expect(await reservations()).toMatchObject([
        { startMs: store.at(19), partySize: 4 },
      ]);
    });

    it('店の取り消しがサイトに伝わっていなければ、いつもどおり送り直す', async () => {
      await cancelWithoutTelling(booking.reservationId!);
      expect(await check()).toMatchObject({ resent: 1, mismatchCount: 0 });
      await settle();
      expect(await check()).toMatchObject({ siteCount: 0, mismatchCount: 0 });
    });

    it('新しい通知が入った後の食い違いは、いつもどおり見つける', async () => {
      await act({
        type: 'change',
        externalId: booking.externalId,
        partySize: 3,
      });
      expect(await reservations()).toMatchObject([{ partySize: 3 }]);
      await submit({
        type: 'reservation.update',
        id: booking.reservationId!,
        changes: { partySize: 1 },
        override: '電話で聞いた',
      });
      await forgetStatuses();
      await age();
      expect(await check()).toMatchObject({ resent: 1, mismatchCount: 0 });
    });
  });

  describe('台帳が断った通知が残っている', () => {
    let booking: Awaited<ReturnType<typeof book>>;
    const correct = (changes: { partySize?: number; startMs?: number }) =>
      submit({
        type: 'reservation.update',
        id: booking.reservationId!,
        changes,
        override: '電話で聞いた',
      });
    beforeEach(async () => {
      booking = await book();
    });

    describe('受付を止めたコースを含む変更', () => {
      beforeEach(async () => {
        const course = await api.db.courses.create({
          data: {
            store_id: store.storeId,
            name: '受付を止めたコース',
            is_active: false,
          },
        });
        const { id } = await connection();
        await api.db.channel_mappings.create({
          data: {
            connection_id: id,
            kind: 'course',
            external_id: 'plan-stopped',
            internal_id: course.id,
            mapped_by: 'manual',
          },
        });
        const receipt = await api.get(ChannelInboundService).receive(id, {
          message_id: `refused-${booking.externalId}`,
          reservation: {
            no: booking.externalId,
            version: 2,
            state: 'OPEN',
            site_name: null,
            visit_at: new Date(booking.startMs).toISOString(),
            adults: 5,
            children: 0,
            seat_code: null,
            plans: [{ code: 'plan-stopped', name: 'コース', count: 5 }],
            customer: { name: '見本 太郎', tel: null, mail: null, lang: 'ja' },
            memo: null,
          },
        });
        expect(receipt).toEqual({
          result: 'failed',
          reason: 'rejected_by_ledger',
        });
        await age();
      });

      it('変更前の人数をサイトへ送らず、受信箱に 1 件だけ出す', async () => {
        const found = {
          resent: 0,
          mismatchCount: 1,
          mismatches: [
            {
              kind: 'different',
              externalId: booking.externalId,
              partySize: 5,
            },
          ],
        };
        expect(await check()).toMatchObject(found);
        await settle();
        expect(await check()).toMatchObject(found);
        expect(await inboxOf('channel_rejected')).toHaveLength(1);
        expect(await inboxOf('channel_mismatch')).toMatchObject([
          { status: 'open' },
        ]);
      });

      it('店の人が人数を決めた後は、伝わっていない人数をいつもどおり送り直す', async () => {
        await correct({ partySize: 3 });
        await forgetStatuses();
        await age();
        expect(await check()).toMatchObject({ resent: 1, mismatchCount: 0 });
        await settle();
        await age();
        expect(await check()).toMatchObject({ resent: 0, mismatchCount: 0 });
      });
    });

    it('来店なしの予約に届いた人数の変更も、前の人数で上書きしない', async () => {
      await api.db
        .$executeRaw`UPDATE booking.reservations SET status = 'no_show' WHERE id = ${booking.reservationId}::uuid`;
      await act({
        type: 'change',
        externalId: booking.externalId,
        partySize: 4,
      });
      expect(await inboxOf('changed_after_end')).toHaveLength(1);
      await age();
      expect(await check()).toMatchObject({
        resent: 0,
        mismatchCount: 1,
        mismatches: [{ externalId: booking.externalId, partySize: 4 }],
      });
    });
  });

  // #2366 一覧は «頼んだ時刻» より後のどこかの姿で、取り込むのはさらに後。取り込んだ時刻の姿とみなすと、
  // その間に届いた店の変更を «客が元に戻した» と取り違える
  describe('客の変更の通知が失われ、照合で見つける', () => {
    let booking: Awaited<ReturnType<typeof book>>;
    beforeEach(async () => {
      booking = await book();
    });
    afterEach(() => jest.restoreAllMocks());
    const correct = async (changes: { partySize?: number }) => {
      const mutationId = randomUUID();
      await submit(
        {
          type: 'reservation.update',
          id: booking.reservationId!,
          changes,
          override: '電話で聞いた',
        },
        { mutationId },
      );
      return mutationId;
    };
    const change = (
      changes: { partySize?: number; startMs?: number },
      isLost = true,
    ) =>
      act({
        type: 'change',
        externalId: booking.externalId,
        ...changes,
        isLost,
      });
    /** サイトが一覧を作る前か、照合が一覧を受け取った後に、1 回だけ割り込む */
    const interrupt = (
      at: 'asked' | 'listed',
      work: () => Promise<unknown>,
    ) => {
      const adapter = api.get(PracticeSiteAdapter);
      const list = adapter.bookings.bind(adapter) as typeof adapter.bookings;
      jest
        .spyOn(adapter, 'bookings')
        .mockImplementationOnce(async (...args) => {
          if (at === 'asked') await work();
          const found = await list(...args);
          if (at === 'listed') await work();
          return found;
        });
    };
    const expectLedger = async (startMs: number, partySize: number) =>
      expect(
        (await reservations()).find(
          ({ externalId }) => externalId === booking.externalId,
        ),
      ).toMatchObject({ startMs, partySize });
    /** 台帳がこの内容になり、次の照合の後に、サイトも同じ内容になる */
    const expectBoth = async (startMs: number, partySize: number) => {
      await expectLedger(startMs, partySize);
      await settle();
      await age();
      await check();
      await settle();
      await expectLedger(startMs, partySize);
      await age();
      expect(await check()).toMatchObject({
        recovered: 0,
        resent: 0,
        mismatchCount: 0,
      });
    };

    it.each([0, 1, 3, 6])(
      '通信の停止の間に店が直した人数は、通信が戻った後の照合で消えない（ほかに失われた予約 %i 件）',
      async (others) => {
        await act({ type: 'outage', isDown: true });
        await correct({ partySize: 4 });
        await settle();
        expect(await connection()).toMatchObject({ status: 'error' });
        await change({ startMs: store.at(19) });
        for (let index = 0; index < others; index++) {
          await book({
            startMs: store.at(20),
            partySize: 1,
            guestName: `見本 ${index}`,
            isLost: true,
          });
        }
        await act({ type: 'outage', isDown: false });
        await check();
        await expectBoth(store.at(19), 4);
      },
    );

    it('照合が一覧を受け取った後に店の人数がサイトへ届いても、店の人数が残る', async () => {
      await correct({ partySize: 4 });
      await change({ startMs: store.at(19) });
      interrupt('listed', settle);
      await check();
      await expectBoth(store.at(19), 4);
    });

    it('照合が一覧を受け取った後に店が人数を直しても、店の人数が残る', async () => {
      await change({ partySize: 3 });
      interrupt('listed', () => correct({ partySize: 4 }));
      await check();
      await expectBoth(store.at(18), 4);
    });

    it('一覧を待つ間に届いた通知の後に、客がもう一度変えていれば、最後の人数になる', async () => {
      interrupt('asked', async () => {
        await change({ partySize: 3 }, false);
        await change({ partySize: 5 });
      });
      await check();
      await expectBoth(store.at(18), 5);
    });

    it('一覧を待つ間に届いた店の人数が一覧に載っていても、店が元に戻した後に入れ直さない', async () => {
      const batchId = await correct({ partySize: 4 });
      interrupt('asked', async () => {
        await settle();
        // 客は日時・人数のほかを変えた。サイトは店の 4 名を載せている
        await change({});
      });
      expect(await check()).toMatchObject({ recovered: 1 });
      await expectLedger(store.at(18), 4);
      await submit({ type: 'batch.undo', batchId });
      await expectBoth(store.at(18), 2);
    });
  });

  it('前のシステムから移した予約は、サイトに無くても不一致に数えない', async () => {
    const booking = await book();
    await act({ type: 'cancel', externalId: booking.externalId });
    await settle();
    await api.db.$executeRaw`
      UPDATE booking.reservations SET external_id = 'MOVED-1', status = 'confirmed', cancelled_at = NULL, cancelled_by = NULL
      WHERE id = ${booking.reservationId}::uuid`;
    await age();
    expect(await check()).toMatchObject({ siteCount: 0, mismatchCount: 0 });
  });

  it('毎時の定期は全部の店を回り、相手が落ちている店は通信エラーとして残す', async () => {
    const lost = await book({ isLost: true });
    const down = await createTestStore(api, { isDemo: true });
    await passSecondFactor(api, down.owner);
    await down.owner.call('post', down.path('/channels/site-controller'), {
      adapter: 'practice',
    });
    await down.owner.call('post', down.path('/channels/practice-site'), {
      type: 'outage',
      isDown: true,
    });
    const swept = await api.get(ChannelReconcileService).sweep();
    expect(swept.checked).toBeGreaterThan(0);
    expect(await reservations()).toMatchObject([
      { externalId: lost.externalId },
    ]);
    const { data } = await down.owner.call<ChannelOverview>(
      'get',
      down.path('/channels'),
    );
    expect(data.siteController).toMatchObject({
      status: 'error',
      lastCheck: null,
    });
    const refused = await down.owner.call(
      'post',
      down.path('/channels/site-controller/check'),
    );
    expect([refused.status, refused.code]).toEqual([
      503,
      'CHANNEL_UNREACHABLE',
    ]);
  });

  it('閲覧だけの人は照合を始められない', async () => {
    const reply = await store.viewer.call(
      'post',
      store.path('/channels/site-controller/check'),
    );
    expect(reply.status).toBe(403);
  });
});

describe('通信の停止', () => {
  const sweep = () => api.get(ChannelOutboundService).sweep();
  /** 停止が始まった時刻と、最後に失敗した時刻を前へずらす */
  const shift = (ms: number) =>
    api.db
      .$executeRaw`UPDATE booking.channel_connections SET last_error_at = last_error_at - ${ms / 1000} * interval '1 second',
      config = jsonb_set(config, '{downSinceMs}', to_jsonb((config->>'downSinceMs')::float8 - ${ms})) WHERE store_id = ${store.storeId}::uuid`;

  it('10 分続いたら受信箱に 1 件出し、戻ったら自動で閉じて送り直す', async () => {
    await act({ type: 'outage', isDown: true });
    await submit(store.newReservation());
    await settle();
    expect(await connection()).toMatchObject({
      status: 'error',
      waitingOutbound: 1,
    });
    expect((await connection()).downSinceMs).not.toBeNull();
    await sweep();
    expect(await inboxOf('channel_down')).toEqual([]);
    await shift(DOWN_NOTICE_MS + 1000);
    await sweep();
    await sweep();
    expect(await inboxOf('channel_down')).toMatchObject([
      { status: 'open', kind: 'correction' },
    ]);
    // 送るものが無くなっていても、見回りが戻ったかを確かめに行く
    await api.db
      .$executeRaw`DELETE FROM booking.outbox WHERE store_id = ${store.storeId}::uuid`;
    await act({ type: 'outage', isDown: false });
    await shift(DOWN_NOTICE_MS);
    await sweep();
    await settle();
    expect(await connection()).toMatchObject({
      status: 'active',
      downSinceMs: null,
      waitingOutbound: 0,
    });
    expect(await inboxOf('channel_down')).toMatchObject([{ status: 'done' }]);
  });

  it('連携を解除すると、知らせも閉じる', async () => {
    await act({ type: 'outage', isDown: true });
    await submit(store.newReservation());
    await settle();
    await shift(DOWN_NOTICE_MS + 1000);
    await sweep();
    await store.owner.call(
      'put',
      store.path('/channels/site-controller/status'),
      { status: 'disconnected' },
    );
    expect(await inboxOf('channel_down')).toMatchObject([{ status: 'done' }]);
  });

  it('最後に受けた時刻と、最後に送れた時刻を分けて見せる', async () => {
    const before = await connection();
    expect(before.lastReceivedMs).toBeNull();
    expect(before.lastSentMs).not.toBeNull();
    await book();
    expect((await connection()).lastReceivedMs).toBeGreaterThan(
      Date.now() - 60_000,
    );
  });
});
