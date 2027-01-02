import { randomUUID } from 'node:crypto';
import type {
  ChannelConnection,
  ChannelOverview,
  PracticeSite,
  PracticeSiteInput,
} from '@shared/contracts/channels';
import { BusinessTransaction } from '../../src/core/business';
import { OutboxDispatcher } from '../../src/core/ledger';
import { ChannelInboundService } from '../../src/v1/business/channels/channel-inbound.service';
import {
  ChannelLinks,
  linkOf,
} from '../../src/v1/business/channels/channel-links.service';
import {
  ChannelOutboundService,
  DOWN_NOTICE_MS,
} from '../../src/v1/business/channels/channel-outbound.service';
import { ChannelReconcileService } from '../../src/v1/business/channels/channel-reconcile.service';
import {
  SiteNotReached,
  type SiteStatusUpdate,
} from '../../src/v1/business/channels/site-controller.adapter';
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
    const correct = async (changes: {
      partySize?: number;
      startMs?: number;
    }) => {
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

    /** サイトが持っている、いまの姿の通知を取っておく。返した関数を呼ぶと届く */
    const hold = async () => {
      const row = await api.db.channel_connections.findFirstOrThrow({
        where: { store_id: store.storeId },
      });
      const listed = await api
        .get(PracticeSiteAdapter)
        .bookings(linkOf(row), 0);
      const found = listed.find(
        ({ externalId }) => externalId === booking.externalId,
      )!;
      return () =>
        api
          .get(ChannelInboundService)
          .take(row, { id: randomUUID(), booking: found });
    };

    // 同じ版の 2 通目を «いまの姿» とみなすと、その前に届いた店の変更を、客が元に戻したことになる
    describe('照合で取り込んだ通知が、後から届く', () => {
      it('店がその後に直した人数が残る', async () => {
        await change({ partySize: 3 });
        const arrive = await hold();
        await check();
        await expectLedger(store.at(18), 3);
        await correct({ partySize: 4 });
        await settle();
        await arrive();
        await expectBoth(store.at(18), 4);
      });

      it('新しい予約でも、店がその後に直した日時と人数が残る', async () => {
        booking = await book({ startMs: store.at(20), isLost: true });
        const arrive = await hold();
        await check();
        const { id: reservationId } = (await reservations()).find(
          ({ externalId }) => externalId === booking.externalId,
        )!;
        booking = { ...booking, reservationId };
        await correct({ partySize: 4, startMs: store.at(21) });
        await settle();
        await arrive();
        await expectBoth(store.at(21), 4);
      });

      it('店が取り消し、通知が届いた後に戻しても、店が直した人数が残る', async () => {
        const press = (action: 'cancel' | 'restore') =>
          submit({
            type: 'reservation.action',
            id: booking.reservationId!,
            action,
          });
        await change({ partySize: 3 });
        const arrive = await hold();
        await check();
        await correct({ partySize: 4 });
        await settle();
        await press('cancel');
        await arrive();
        await press('restore');
        await expectBoth(store.at(18), 4);
      });

      it('照合の一覧に店の人数が載っていても、その人数が残る', async () => {
        await change({ partySize: 3 });
        const arrive = await hold();
        await correct({ partySize: 4 });
        await settle();
        await check();
        await arrive();
        await expectBoth(store.at(18), 4);
      });
    });

    // 一覧が店の変更より前に作られていると、サイトが違って見える。店の変更を送り直すと、その後の客の変更を消す
    describe('一覧が作られた後に、店の変更がサイトへ届く', () => {
      const expectNotice = async (...statuses: ('open' | 'done')[]) =>
        expect(
          (await inboxOf('channel_mismatch')).map(({ status }) => status),
        ).toEqual(statuses);
      /** サイトが、受け取った店の変更を反映しない */
      const ignorePushes = () =>
        jest
          .spyOn(api.get(PracticeSiteAdapter), 'pushStatus')
          .mockResolvedValue();
      const none = { recovered: 0, resent: 0, mismatchCount: 0 };
      const found = {
        resent: 0,
        mismatchCount: 1,
        mismatches: [{ kind: 'different' }],
      };

      it.each(['失われる', '照合の後に届く'])(
        'その後に客が前の人数へ戻せば、客の人数になる（通知は%s）',
        async (way) => {
          await correct({ partySize: 4 });
          await age();
          let arrive: (() => Promise<unknown>) | undefined;
          interrupt('listed', async () => {
            await settle();
            await change({ partySize: 2 });
            arrive = await hold();
          });
          expect(await check()).toMatchObject(none);
          await settle();
          if (way === '照合の後に届く') await arrive?.();
          else expect(await check()).toMatchObject({ ...none, recovered: 1 });
          await expectBoth(store.at(18), 2);
          await expectNotice();
        },
      );

      it('次の照合では必ず比べ、送り直しても違っていれば受信箱に出す', async () => {
        ignorePushes();
        await correct({ partySize: 4 });
        await age();
        interrupt('listed', settle);
        expect(await check()).toMatchObject(none);
        expect(await check()).toMatchObject({ ...none, resent: 1 });
        await settle();
        expect(await check()).toMatchObject(found);
        await expectNotice('open');
        // 知らせた後に比べられない照合があっても、知らせを閉じない
        await correct({ partySize: 3 });
        await age();
        interrupt('listed', settle);
        expect(await check()).toMatchObject(found);
        await expectNotice('open');
      });

      it('一覧に載っていなかった予約も、次の照合で必ず比べる', async () => {
        await correct({ partySize: 4 });
        await age();
        const list = jest.spyOn(api.get(PracticeSiteAdapter), 'bookings');
        list.mockImplementationOnce(async () => {
          await settle();
          return [];
        });
        expect(await check()).toMatchObject(none);
        list.mockResolvedValueOnce([]);
        expect(await check()).toMatchObject({
          ...found,
          mismatches: [{ kind: 'extra', externalId: booking.externalId }],
        });
        expect(await check()).toMatchObject(none);
      });

      it('照合のたびに店の変更が届いても、続けて除かず、受信箱に出す', async () => {
        ignorePushes();
        await correct({ partySize: 4 });
        await age();
        interrupt('listed', settle);
        expect(await check()).toMatchObject(none);
        for (const partySize of [3, 4]) {
          await correct({ partySize });
          await age();
          interrupt('listed', settle);
          expect(await check()).toMatchObject(found);
          await expectNotice('open');
        }
      });

      it('送り直しが次の照合の一覧より後に届いたら、その次の照合で決めて、受信箱に出す', async () => {
        ignorePushes();
        // 送り直しは、次の照合の間に送る
        jest.spyOn(api.get(OutboxDispatcher), 'kick').mockReturnValue();
        await correct({ partySize: 4 });
        await forgetStatuses();
        await age();
        expect(await check()).toMatchObject({ ...none, resent: 1 });
        interrupt('listed', settle);
        expect(await check()).toMatchObject(none);
        await expectNotice();
        expect(await check()).toMatchObject(found);
        await expectNotice('open');
      });
    });
  });

  // #2366 一覧の «取り消し済み» は、店の取り消しが届いた結果のことがある。客の取り消しとして台帳に入れると、
  // 店が取り消しを戻した予約が消える
  describe('店が取り消し、その取り消しを戻した予約を照合する', () => {
    const MEMO = '窓側で';
    let booking: Awaited<ReturnType<typeof book>>;
    /** 照合 1 回の、サイトが一覧を作る前と、照合が一覧を受け取った後に割り込む */
    let asked: (() => Promise<unknown>) | undefined;
    let listed: (() => Promise<unknown>) | undefined;
    beforeEach(async () => {
      booking = await book();
      asked = listed = undefined;
      const adapter = api.get(PracticeSiteAdapter);
      const list = adapter.bookings.bind(adapter) as typeof adapter.bookings;
      jest.spyOn(adapter, 'bookings').mockImplementation(async (...args) => {
        await asked?.();
        const found = await list(...args);
        await listed?.();
        asked = listed = undefined;
        // お試しのサイトの «変更» は日時と人数だけなので、失われた変更の要望は、ここで載せる
        return found.map((item) =>
          item.revision > 1 ? { ...item, request: MEMO } : item,
        );
      });
    });
    afterEach(() => jest.restoreAllMocks());

    const press = (action: 'cancel' | 'restore') =>
      submit({
        type: 'reservation.action',
        id: booking.reservationId!,
        action,
      });
    const byGuest = (type: 'change' | 'cancel', isLost = true) =>
      act({ type, externalId: booking.externalId, isLost });
    /** 店の変更の受け取りだけを差し替える */
    const onPush = (answer: () => Promise<void>) =>
      jest
        .spyOn(api.get(PracticeSiteAdapter), 'pushStatus')
        .mockImplementation(answer);
    const expectLedger = async (expected: object) =>
      expect(await reservations()).toMatchObject([expected]);
    const expectNotice = async (...statuses: ('open' | 'done')[]) =>
      expect(
        (await inboxOf('channel_mismatch')).map(({ status }) => status),
      ).toEqual(statuses);
    const extra = () => ({
      recovered: 0,
      resent: 0,
      mismatchCount: 1,
      mismatches: [{ kind: 'extra', externalId: booking.externalId }],
    });
    const settled = { recovered: 0, resent: 0, mismatchCount: 0 };

    const ORDERS: Record<string, () => Promise<unknown>> = {
      店の取り消しが届く前: async () => {
        await press('cancel');
        await check();
        await settle();
        await press('restore');
      },
      '一覧を待つ間に店の取り消しが届き、受け取った後に店が戻す': async () => {
        await press('cancel');
        asked = settle;
        listed = () => press('restore');
        await check();
      },
      '店の取り消しが届いた後、店が戻す前': async () => {
        await press('cancel');
        await settle();
        await check();
        await press('restore');
      },
      '店の取り消しの返事を待つ間、店が戻した後': async () => {
        const adapter = api.get(PracticeSiteAdapter);
        const push = adapter.pushStatus.bind(
          adapter,
        ) as typeof adapter.pushStatus;
        jest
          .spyOn(adapter, 'pushStatus')
          .mockImplementationOnce(async (...args) => {
            await push(...args);
            await press('restore');
            await check();
            throw new Error('no reply');
          });
        await press('cancel');
        await settle();
      },
      '店が戻した後、戻したことが届く前': async () => {
        await press('cancel');
        await settle();
        await press('restore');
        await check();
      },
      '一覧を受け取った後に、戻したことが届く': async () => {
        await press('cancel');
        await settle();
        await press('restore');
        listed = settle;
        await check();
      },
      戻したことが届いた後: async () => {
        await press('cancel');
        await settle();
        await press('restore');
        await settle();
        await check();
      },
    };
    it.each(
      Object.keys(ORDERS).flatMap((order) => [
        { order, isLost: true },
        { order, isLost: false },
      ]),
    )(
      '予約が残り、サイトも予約ありに戻る（照合は$order、取り逃し: $isLost）',
      async ({ order, isLost }) => {
        if (isLost) await byGuest('change');
        await ORDERS[order]();
        await expectLedger({ status: 'confirmed' });
        await settle();
        // 取り逃した客の変更は、サイトが予約ありに戻った後の照合で入る
        await age();
        await check();
        await settle();
        await age();
        expect(await check()).toMatchObject({ siteCount: 1, ...settled });
        await expectLedger({
          status: 'confirmed',
          partySize: 2,
          guestRequest: isLost ? MEMO : null,
        });
        expect(
          (await inboxOf('channel_mismatch')).filter(
            ({ status }) => status === 'open',
          ),
        ).toEqual([]);
      },
    );

    it('客の取り消しか決められない間は、台帳に残して受信箱に出し、決まれば閉じる', async () => {
      await byGuest('change');
      await press('cancel');
      await settle();
      await press('restore');
      expect(await check()).toMatchObject(extra());
      await expectLedger({ status: 'confirmed' });
      await expectNotice('open');
      await settle();
      await age();
      expect(await check()).toMatchObject({ mismatchCount: 0 });
      await expectLedger({ status: 'confirmed' });
      await expectNotice('done');
    });

    it('決まって閉じた後に、同じ予約でもう一度決められなくなれば、受信箱に出し直す', async () => {
      const cancelAndRestore = async () => {
        await byGuest('change');
        await press('cancel');
        await settle();
        await press('restore');
        expect(await check()).toMatchObject(extra());
      };
      await cancelAndRestore();
      await settle();
      await age();
      await check();
      await expectNotice('done');
      await cancelAndRestore();
      await expectNotice('done', 'open');
      // 店の人が確認済みにしたら、続いている間は出し直さない
      const [, { id }] = await inboxOf('channel_mismatch');
      await submit({ type: 'inbox.resolve', id });
      expect(await check()).toMatchObject(extra());
      await expectNotice('done', 'done');
    });

    it('取り逃しが無ければ、戻したことが届くまでの間の «取り消し済み» は受信箱に出さない', async () => {
      await press('cancel');
      await settle();
      await press('restore');
      expect(await check()).toMatchObject(settled);
      await expectNotice();
    });

    describe('客がサイトで取り消した', () => {
      const byMedia = { status: 'cancelled', cancelledBy: 'media' };

      it.each([
        { way: '通知が届いた', isLost: false },
        { way: '通知が失われた', isLost: true },
      ])(
        '店が戻したことが届いた後なら、取り消しになる（$way）',
        async ({ isLost }) => {
          await press('cancel');
          await settle();
          await press('restore');
          await settle();
          await byGuest('cancel', isLost);
          await check();
          await expectLedger(byMedia);
          await settle();
          await age();
          expect(await check()).toMatchObject({ siteCount: 0, ...settled });
          await expectLedger(byMedia);
          await expectNotice();
        },
      );

      it('店の取り消しが届く前に店が戻していれば、取り消しになる', async () => {
        await press('cancel');
        await press('restore');
        await byGuest('cancel');
        expect(await check()).toMatchObject({ recovered: 1, mismatchCount: 0 });
        await expectLedger(byMedia);
      });

      it('店の取り消しより前だったと後で分かれば、取り消しになる', async () => {
        await byGuest('cancel');
        await press('cancel');
        await settle();
        await press('restore');
        expect(await check()).toMatchObject(extra());
        await expectLedger({ status: 'confirmed' });
        // 店が戻したことが届いても、サイトは取り消しのまま
        await settle();
        await age();
        expect(await check()).toMatchObject({ recovered: 1, mismatchCount: 0 });
        await expectLedger(byMedia);
        await expectNotice('done');
      });
    });

    describe('サイトの側で、予約ありに戻らない', () => {
      it.each([true, false])(
        'サイトが受け付けなければ、台帳に残して受信箱に出す（取り逃し: %s）',
        async (isLost) => {
          if (isLost) await byGuest('change');
          await press('cancel');
          await settle();
          onPush(() => Promise.reject(new SiteNotReached()));
          await press('restore');
          await settle();
          await age();
          for (let index = 0; index < 2; index++) {
            expect(await check()).toMatchObject(extra());
            await settle();
          }
          // 送信をあきらめた後も、同じ
          await api.db
            .$executeRaw`UPDATE booking.outbox SET status = 'failed' WHERE store_id = ${store.storeId}::uuid AND status = 'pending'`;
          expect(await check()).toMatchObject(extra());
          await expectLedger({ status: 'confirmed' });
          await expectNotice('open');
        },
      );

      it('届いたか分からない間は、台帳に残して受信箱に出す', async () => {
        await byGuest('change');
        await press('cancel');
        await settle();
        onPush(() => Promise.reject(new Error('no reply')));
        await press('restore');
        await settle();
        await age();
        expect(await check()).toMatchObject(extra());
        await expectLedger({ status: 'confirmed' });
        await expectNotice('open');
      });

      it('受け付けても戻らなければ、受信箱に出す', async () => {
        await press('cancel');
        await settle();
        onPush(() => Promise.resolve());
        await press('restore');
        await settle();
        await age();
        expect(await check()).toMatchObject(extra());
        await expectLedger({ status: 'confirmed' });
        await expectNotice('open');
      });
    });
  });

  /** #2393 接続をやり直しても、サイトは前の予約を持ち続けている */
  describe('接続をやり直す前に、店の変更をサイトへ送れていない', () => {
    let booking: Awaited<ReturnType<typeof book>>;
    let site: PracticeSiteAdapter;
    let first: string;
    let pushed: SiteStatusUpdate[];
    beforeEach(async () => {
      booking = await book();
      first = (await connection()).id;
      site = api.get(PracticeSiteAdapter);
      pushed = [];
      const list = site.bookings.bind(site) as typeof site.bookings;
      const push = site.pushStatus.bind(site) as typeof site.pushStatus;
      jest
        .spyOn(site, 'bookings')
        .mockImplementation((link, fromMs) =>
          list({ ...link, connectionId: first }, fromMs),
        );
      jest.spyOn(site, 'pushStatus').mockImplementation((link, update) => {
        pushed.push(update);
        return push({ ...link, connectionId: first }, update);
      });
    });
    afterEach(() => jest.restoreAllMocks());

    const press = (action: 'cancel' | 'restore') =>
      submit({
        type: 'reservation.action',
        id: booking.reservationId!,
        action,
      });
    const correct = (partySize: number) =>
      submit({
        type: 'reservation.update',
        id: booking.reservationId!,
        changes: { partySize },
        override: '電話で聞いた',
      });
    const disconnect = () =>
      store.owner.call('put', store.path('/channels/site-controller/status'), {
        status: 'disconnected',
      });
    const connect = async () => {
      const reply = await store.owner.call(
        'post',
        store.path('/channels/site-controller'),
        { adapter: 'practice' },
      );
      expect([reply.status, reply.code]).toEqual([200, null]);
    };
    const held = async () => (await site.held(first))[0];
    /** 送る時刻が来たものだけを送る */
    const drain = () => api.get(OutboxDispatcher).drain();

    const ORDERS: Record<string, () => Promise<unknown>> = {
      戻した直後に接続をやり直す: async () => {
        await press('restore');
        await disconnect();
        await connect();
      },
      '戻した後に接続を解除し、送る時刻を過ぎてから接続する': async () => {
        await press('restore');
        await disconnect();
        await settle();
        await connect();
      },
      接続を解除している間に戻す: async () => {
        await disconnect();
        await press('restore');
        await settle();
        await connect();
      },
      '解除と接続を 2 回くり返す': async () => {
        await press('restore');
        for (let index = 0; index < 2; index++) {
          await disconnect();
          await settle();
          await connect();
        }
      },
    };
    it.each(Object.keys(ORDERS))(
      '店が取り消しを戻したことがサイトに伝わり、不一致が残らない（%s）',
      async (order) => {
        await press('cancel');
        await settle();
        expect(await held()).toMatchObject({ storeStatus: 'cancelled' });
        await ORDERS[order]();
        // これから送る。送り終わる前に、不一致として見せない
        expect(await inboxOf('channel_mismatch')).toEqual([]);
        await settle();
        expect(await held()).toMatchObject({ storeStatus: 'confirmed' });
        await age();
        expect(await check()).toMatchObject({ resent: 0, mismatchCount: 0 });
        expect(await reservations()).toMatchObject([{ status: 'confirmed' }]);
      },
    );

    it('取り消してすぐに接続をやり直しても、1 分の間は送らず、その間に戻せる', async () => {
      await press('cancel');
      await disconnect();
      await connect();
      await drain();
      expect(pushed).toEqual([]);
      await press('restore');
      await settle();
      expect(pushed.map(({ status }) => status)).toEqual(['confirmed']);
    });

    it('サイトで客が変えた内容を先に取り込み、変更前の日時で上書きしない', async () => {
      await correct(4);
      await act({
        type: 'change',
        externalId: booking.externalId,
        startMs: store.at(19),
        partySize: 2,
        isLost: true,
      });
      await disconnect();
      await settle();
      await connect();
      await settle();
      expect(pushed).toMatchObject([{ startMs: store.at(19), partySize: 4 }]);
      expect(await reservations()).toMatchObject([
        { startMs: store.at(19), partySize: 4 },
      ]);
    });

    it('サイトで客が取り消していれば、店の変更を送らず、取り消しを台帳に入れる', async () => {
      await correct(4);
      await act({
        type: 'cancel',
        externalId: booking.externalId,
        isLost: true,
      });
      await disconnect();
      await connect();
      await settle();
      expect(pushed).toEqual([]);
      expect(await reservations()).toMatchObject([{ status: 'cancelled' }]);
    });

    it('接続したときにサイトと通信できなければ、次の照合で引き継ぐ', async () => {
      await press('cancel');
      await settle();
      await press('restore');
      await disconnect();
      jest.spyOn(site, 'bookings').mockRejectedValueOnce(new Error('down'));
      await connect();
      await settle();
      expect(await held()).toMatchObject({ storeStatus: 'cancelled' });
      expect(await check()).toMatchObject({ mismatchCount: 0 });
      await settle();
      expect(await held()).toMatchObject({ storeStatus: 'confirmed' });
    });

    it('送信済みの変更と、終わった予約の変更は送り直さない', async () => {
      await correct(4);
      await settle();
      expect(pushed).toHaveLength(1);
      await disconnect();
      await connect();
      await settle();
      expect(pushed).toHaveLength(1);

      await correct(3);
      await disconnect();
      await settle();
      await api.db
        .$executeRaw`UPDATE booking.reservations SET start_at = start_at - interval '30 days', end_at = end_at - interval '30 days',
        service_date = service_date - 30 WHERE store_id = ${store.storeId}::uuid`;
      await connect();
      await settle();
      expect(pushed).toHaveLength(1);
    });

    it('別のサイトへの未送信の変更は引き継がない', async () => {
      await correct(4);
      await disconnect();
      await settle();
      await api.db.channel_connections.update({
        where: { id: first },
        data: { adapter: 'other' },
      });
      await connect();
      await settle();
      expect(pushed).toEqual([]);
    });

    const unsent = () =>
      api.db.outbox.findMany({
        where: { store_id: store.storeId, topic: 'channel.status' },
        select: { connection_id: true, status: true },
      });
    it('別のサイトに切り替えた後の変更は、予約を受け付けたサイトの分として控え、いまのサイトへ送らない (#2405)', async () => {
      await disconnect();
      await api.db.channel_connections.update({
        where: { id: first },
        data: { adapter: 'other' },
      });
      await connect();
      await correct(4);
      await settle();
      expect(pushed).toEqual([]);
      expect(await unsent()).toEqual([
        { connection_id: first, status: 'failed' },
      ]);
    });

    it('接続を解除したままの店の送れなかった記録は、引き継ぐ期間の間だけ残す (#2405)', async () => {
      await disconnect();
      await correct(4);
      await settle();
      await correct(3);
      await settle();
      const sweep = () => api.get(ChannelOutboundService).sweep();
      await sweep();
      expect(await unsent()).toHaveLength(2);
      const daysBack = (days: number) => api.db.$executeRaw`
        UPDATE booking.reservations SET start_at = now() - ${days} * interval '1 day',
          end_at = now() - ${days} * interval '1 day' + interval '2 hours' WHERE store_id = ${store.storeId}::uuid`;
      await daysBack(0.9);
      await sweep();
      expect(await unsent()).toHaveLength(2);
      await daysBack(1.1);
      await sweep();
      expect(await unsent()).toEqual([]);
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
  afterEach(() => jest.restoreAllMocks());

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

  it.each(['送る前', '届いた後'])(
    '送信の記録が DB の側で失敗しても、«つながっていません» にせず、後で送り直す（%sの記録）',
    async (when) => {
      const booking = await book();
      await submit({
        type: 'reservation.update',
        id: booking.reservationId!,
        changes: { partySize: 4 },
        override: '電話で聞いた',
      });
      const { db } = api.get(BusinessTransaction);
      const query = when === '送る前' ? '$queryRaw' : '$executeRaw';
      const original = db[query].bind(db) as (...args: unknown[]) => unknown;
      const failing = jest.fn(() => Promise.reject(new Error('DB')));
      const spy = jest
        .spyOn(db, query)
        .mockImplementation((...args: unknown[]) =>
          String(args[0]).includes(
            when === '送る前'
              ? 'INSERT INTO booking.outbound_updates'
              : 'UPDATE booking.outbound_updates',
          )
            ? (failing() as never)
            : (original(...args) as never),
        );
      await api.db
        .$executeRaw`UPDATE booking.outbox SET next_attempt_at = now() WHERE status = 'pending' AND store_id = ${store.storeId}::uuid`;
      await api.get(OutboxDispatcher).drain();
      expect(failing).toHaveBeenCalledTimes(1);
      expect(await connection()).toMatchObject({
        status: 'active',
        lastError: null,
        downSinceMs: null,
        waitingOutbound: 1,
      });
      spy.mockRestore();
      await settle();
      expect(await connection()).toMatchObject({
        status: 'active',
        waitingOutbound: 0,
      });
      await age();
      expect(await check()).toMatchObject({ resent: 0, mismatchCount: 0 });
      expect((await act({ type: 'outage', isDown: false })).bookings).toEqual([
        expect.objectContaining({ partySize: 4 }),
      ]);
    },
  );

  /** #2393 席とコースの一覧は、接続したときと、再開したときに読む */
  describe.each(['接続', '再開'])('席とコースの一覧の更新（%s）', (when) => {
    const setStatus = (status: string) =>
      store.owner.call('put', store.path('/channels/site-controller/status'), {
        status,
      });
    const update = async () => {
      if (when === '再開') {
        await setStatus('paused');
        await setStatus('active');
        return;
      }
      await setStatus('disconnected');
      await store.owner.call('post', store.path('/channels/site-controller'), {
        adapter: 'practice',
      });
    };
    /** 一覧の更新の直後の記録。続く在庫の送信が成功すると、通信の記録は消える */
    const failures = () => jest.spyOn(api.get(ChannelLinks), 'noteFailure');
    const countMappings = async () =>
      api.db.channel_mappings.count({
        where: { connection_id: (await connection()).id },
      });
    beforeEach(() =>
      api.db.channel_mappings.deleteMany({
        where: { channel_connections: { store_id: store.storeId } },
      }),
    );

    it('台帳の側で保存できなくても、«つながっていません» にせず、次の更新で保存する', async () => {
      const failed = failures();
      const save = jest
        .spyOn(api.get(ChannelLinks), 'saveCatalog')
        .mockRejectedValueOnce(new Error('DB'));
      await update();
      expect(save).toHaveBeenCalledTimes(1);
      expect(failed).not.toHaveBeenCalled();
      expect(await connection()).toMatchObject({
        status: 'active',
        lastError: null,
        downSinceMs: null,
      });
      expect(await countMappings()).toBe(0);
      await update();
      expect(await countMappings()).toBeGreaterThan(0);
    });

    it('サイトから読めなければ、通信の失敗として残す', async () => {
      const failed = failures();
      jest
        .spyOn(api.get(PracticeSiteAdapter), 'catalog')
        .mockRejectedValueOnce(new Error('down'));
      await update();
      expect(failed).toHaveBeenCalledWith(
        (await connection()).id,
        'unreachable',
      );
    });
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
