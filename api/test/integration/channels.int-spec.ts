import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type {
  ChannelEvents,
  ChannelMappings,
  ChannelOverview,
  PracticeSite,
  PracticeSiteInput,
} from '@shared/contracts/channels';
import type { InboxList } from '@shared/contracts/inbox';
import { BusinessTransaction } from '../../src/core/business';
import { LedgerWriter, OutboxDispatcher } from '../../src/core/ledger';
import { ChannelInboundService } from '../../src/v1/business/channels/channel-inbound.service';
import { ChannelLinks } from '../../src/v1/business/channels/channel-links.service';
import { ChannelNotices } from '../../src/v1/business/channels/channel-notices.service';
import { ChannelOutboundService } from '../../src/v1/business/channels/channel-outbound.service';
import { PracticeSiteAdapter } from '../../src/v1/mock/site-controller/practice-site.adapter';
import { startTestApi, type TestApi } from './support/api';
import {
  createTestStore,
  DATE,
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

/** 店の人の操作は 1 分待って伝えるので、待ち時間を飛ばしてから送る */
async function settle() {
  for (let i = 0; i < 6; i++) {
    await api.db
      .$executeRaw`UPDATE booking.outbox SET next_attempt_at = now() WHERE status = 'pending' AND store_id = ${store.storeId}::uuid`;
    if ((await api.get(OutboxDispatcher).drain()) === 0) return;
  }
}
const SITE = '/channels/practice-site';
const site = async () =>
  (await store.owner.call<PracticeSite>('get', store.path(SITE))).data;
const act = async (input: Partial<PracticeSiteInput>) => {
  const reply = await store.staff.call<PracticeSite>(
    'post',
    store.path(SITE),
    input,
  );
  expect(reply.status).toBe(200);
  return reply.data;
};
const guest = { guestName: '見本 太郎', phoneE164: '+819012340000' };
const book = async (extra: object = {}) => {
  const { bookings } = await act({
    type: 'book',
    startMs: store.at(18),
    partySize: 2,
    ...guest,
    ...extra,
  });
  return bookings[0];
};
const overview = async () =>
  (await store.owner.call<ChannelOverview>('get', store.path('/channels'))).data
    .siteController;
const events = async () =>
  (
    await store.owner.call<ChannelEvents>(
      'get',
      store.path('/channels/site-controller/events'),
    )
  ).data.items;
const connectionId = async () => (await overview())!.id;
const reservations = async (date = DATE) =>
  Object.values((await store.readLedger(date)).reservations);
const submit = async (...args: Parameters<TestStore['mutation']>) => {
  const reply = await store.manager.call(
    'post',
    store.path('/mutations'),
    store.mutation(...args),
  );
  expect(reply.data.results[0].reason).toBeNull();
};
/** 店の人が、予約を次の日の同じ時刻へ動かす */
const moveToNextDay = async (id: string): Promise<number> => {
  const startMs = store.at(18, 0, nextDay(DATE));
  const reply = await store.manager.call(
    'post',
    store.path('/mutations'),
    store.mutation(
      {
        type: 'reservation.update',
        id,
        changes: { startMs },
        override: '電話で聞いた',
      },
      { serviceDate: nextDay(DATE) },
    ),
  );
  expect(reply.data.results[0].reason).toBeNull();
  return startMs;
};
const stockAt = async (hour: number) => {
  const day = (await site()).inventory.find(
    ({ serviceDate }) => serviceDate === DATE,
  );
  return day?.seatTypes[0]?.slots.find(
    ({ startMs }) => startMs === store.at(hour),
  );
};

describe('サイトから届いた予約', () => {
  it('台帳に入り、同じ通知が 2 回届いても 1 件', async () => {
    const booking = await book({ isSentTwice: true });
    expect(await reservations()).toMatchObject([
      {
        id: booking.reservationId,
        status: 'confirmed',
        source: 'site_controller',
        sourceMedia: 'お試しサイト A',
        externalId: booking.externalId,
        guestName: guest.guestName,
        partySize: 2,
      },
    ]);
    expect(await events()).toMatchObject([
      { result: 'processed', reason: null, revision: 1 },
    ]);
    expect(Object.values((await store.readLedger()).inbox)).toMatchObject([
      { kind: 'new' },
    ]);
  });

  it('同時に 5 通届いても、最後の姿になる', async () => {
    const id = await connectionId();
    const inbound = api.get(ChannelInboundService);
    await Promise.all(
      [3, 1, 5, 2, 4].map((version) =>
        inbound.receive(id, wire({ version, adults: version })),
      ),
    );
    const rows = await reservations();
    expect(rows).toMatchObject([{ partySize: 5 }]);
    const results = await events();
    expect(results.filter(({ result }) => result === 'received')).toEqual([]);
  });

  it('変更と取消が反映され、順番が入れ替わっても最後の姿になる', async () => {
    const { externalId } = await book();
    await act({
      type: 'change',
      externalId,
      startMs: store.at(20),
      partySize: 4,
      isOutOfOrder: true,
    });
    expect(await reservations()).toMatchObject([
      { startMs: store.at(20), partySize: 4 },
    ]);
    expect((await events())[0]).toMatchObject({
      result: 'ignored',
      reason: 'older_revision',
    });
    expect((await events()).map(({ isChange }) => isChange)).toEqual([
      true,
      true,
      false,
    ]);
    await act({ type: 'cancel', externalId });
    expect(await reservations()).toMatchObject([
      { status: 'cancelled', cancelledBy: 'media' },
    ]);
    expect((await events())[0]).toMatchObject({
      status: 'cancelled',
      isChange: false,
    });
  });

  it('予約より先に届いた取消のあとの «予約» は、台帳に入れない', async () => {
    const id = await connectionId();
    const inbound = api.get(ChannelInboundService);
    expect(
      await inbound.receive(id, wire({ version: 2, state: 'CANCEL' })),
    ).toEqual({ result: 'ignored', reason: 'unknown_booking' });
    expect(await inbound.receive(id, wire({ version: 1 }))).toEqual({
      result: 'ignored',
      reason: 'older_revision',
    });
    expect(await reservations()).toEqual([]);
    // サイトで取り直した
    await inbound.receive(id, wire({ version: 3 }));
    await inbound.receive(id, wire({ version: 4, state: 'CANCEL' }));
    await inbound.receive(id, wire({ version: 5, adults: 3 }));
    expect(await reservations()).toMatchObject([
      { status: 'confirmed', partySize: 3 },
    ]);
  });

  it('日をまたぐ変更で、元の日から消える', async () => {
    const { externalId } = await book();
    const next = store.at(18, 0, nextDay(DATE));
    await act({ type: 'change', externalId, startMs: next });
    expect(await reservations()).toEqual([]);
    expect(await reservations(nextDay(DATE))).toMatchObject([
      { startMs: next },
    ]);
  });

  // #2359 台帳は 1 日ずつ読む。予約のある日と違う日に当てると、卓の空きを確かめられない
  it('取り消しの後に別の日で取り直すと、元の日の卓が埋まっていても台帳に入る', async () => {
    const id = await connectionId();
    const inbound = api.get(ChannelInboundService);
    await inbound.receive(id, wire({ version: 1 }));
    await inbound.receive(id, wire({ version: 2, state: 'CANCEL' }));
    for (let i = 0; i < 2; i++) await book();
    const visit_at = new Date(store.at(18, 0, nextDay(DATE))).toISOString();
    expect(await inbound.receive(id, wire({ version: 3, visit_at }))).toEqual({
      result: 'processed',
      reason: null,
    });
    expect(await reservations(nextDay(DATE))).toMatchObject([
      { externalId: 'S-1', status: 'confirmed' },
    ]);
  });

  // #2364 元の日に戻した時点では満席なので、卓の案内が 1 件出る。取り直した日で卓が決まれば、もう要らない
  it('満席の日から別の日に取り直して卓が決まると、«空いている卓が無い» の案内は残らない', async () => {
    const id = await connectionId();
    const inbound = api.get(ChannelInboundService);
    const openSeating = async () =>
      (
        await store.manager.call<InboxList>('get', store.path('/inbox'))
      ).data.items.filter(({ kind }) => kind === 'overlap');
    await inbound.receive(id, wire({ version: 1, adults: 4 }));
    await inbound.receive(id, wire({ version: 2, state: 'CANCEL' }));
    for (let i = 0; i < 2; i++) await book({ partySize: 4 });
    const visit_at = new Date(store.at(18, 0, nextDay(DATE))).toISOString();
    await inbound.receive(id, wire({ version: 3, adults: 4, visit_at }));
    const [moved] = await reservations(nextDay(DATE));
    expect(moved).toMatchObject({ externalId: 'S-1', isUnassigned: false });
    expect(await openSeating()).toEqual([]);
  });

  it('取り直した日も満席なら、案内はその日の 1 件だけになる', async () => {
    const id = await connectionId();
    const inbound = api.get(ChannelInboundService);
    await inbound.receive(id, wire({ version: 1, adults: 4 }));
    await inbound.receive(id, wire({ version: 2, state: 'CANCEL' }));
    for (let i = 0; i < 2; i++) await book({ partySize: 4 });
    const startMs = store.at(18, 0, nextDay(DATE));
    for (let i = 0; i < 2; i++)
      await submit(store.newReservation({ startMs, partySize: 4 }), {
        serviceDate: nextDay(DATE),
      });
    const visit_at = new Date(startMs).toISOString();
    await inbound.receive(id, wire({ version: 3, adults: 4, visit_at }));
    const moved = (await reservations(nextDay(DATE))).find(
      ({ externalId }) => externalId === 'S-1',
    );
    expect(moved).toMatchObject({ startMs, isUnassigned: true });
    const open = await api.db.inbox_items.findMany({
      where: { store_id: store.storeId, kind: 'overlap', status: 'open' },
    });
    expect(open.map(({ payload }) => payload)).toEqual([
      expect.objectContaining({ code: 'unassigned', startMs }),
    ]);
  });

  it('店が日付を直した予約にも、サイトの人数の変更が入る', async () => {
    const booking = await book();
    const startMs = await moveToNextDay(booking.reservationId!);
    await act({
      type: 'change',
      externalId: booking.externalId,
      partySize: 4,
    });
    expect(await reservations(nextDay(DATE))).toMatchObject([
      { startMs, partySize: 4 },
    ]);
  });

  it('店が直した人数は、サイトの別の変更で消えない', async () => {
    const booking = await book();
    await submit({
      type: 'reservation.update',
      id: booking.reservationId!,
      changes: { partySize: 3, staffNote: '電話で 3 名に' },
      override: '電話で聞いた',
    });
    await act({
      type: 'change',
      externalId: booking.externalId,
      startMs: store.at(19),
    });
    expect(await reservations()).toMatchObject([
      { startMs: store.at(19), partySize: 3, staffNote: '電話で 3 名に' },
    ]);
  });

  it('満席でも断らず、卓の決まっていない予約として受信箱に出す', async () => {
    for (let i = 0; i < 5; i++) await book({ partySize: 4 });
    const state = await store.readLedger();
    expect(Object.keys(state.reservations)).toHaveLength(5);
    const inbox = Object.values(state.inbox).map(({ kind }) => kind);
    expect(inbox).toContain('overlap');
  });

  it('台帳に無いコースは捨てずに、要望の欄で見せる', async () => {
    await book({ courseCode: 'plan-x', request: '窓側で' });
    const [row] = await reservations();
    expect(row.guestRequest).toBe('窓側で\nコース: 記念日のお祝いセット ×2');
  });

  it('来店の後に届いた取消は、来店を残して受信箱に出す', async () => {
    const booking = await book();
    await api.db
      .$executeRaw`UPDATE booking.reservations SET status = 'left', arrived_at = start_at, seated_at = start_at, left_at = end_at WHERE id = ${booking.reservationId}::uuid`;
    await act({ type: 'cancel', externalId: booking.externalId });
    expect(await reservations()).toMatchObject([{ status: 'left' }]);
    expect((await events())[0]).toMatchObject({ result: 'processed' });
    const inbox = Object.values((await store.readLedger()).inbox);
    expect(inbox).toContainEqual(
      expect.objectContaining({
        kind: 'offline_conflict',
        payload: expect.objectContaining({ code: 'cancel_after_arrival' }),
      }),
    );
  });

  it('台帳に入れられないものは、失敗と記録して受信箱に出す', async () => {
    const write = jest
      .spyOn(api.get(LedgerWriter), 'write')
      .mockResolvedValueOnce({
        outcome: 'rejected',
        code: 'invalid_input',
        reason: null,
        warnings: [],
        seq: null,
        isRepeat: false,
      });
    const { externalId } = await book();
    write.mockRestore();
    expect((await events())[0]).toMatchObject({
      result: 'failed',
      reason: 'rejected_by_ledger',
    });
    const inbox = Object.values((await store.readLedger()).inbox);
    expect(inbox).toMatchObject([
      {
        kind: 'correction',
        payload: { code: 'channel_rejected', externalId, isCancelled: false },
      },
    ]);
  });

  it('読めない電文は断り、接続の異常として見せる', async () => {
    const id = await connectionId();
    const inbound = api.get(ChannelInboundService);
    for (let i = 0; i < 2; i++) {
      await expect(inbound.receive(id, { nonsense: 1 })).rejects.toThrow();
    }
    expect(await overview()).toMatchObject({
      status: 'error',
      lastError: 'unreadable',
    });
    const inbox = Object.values((await store.readLedger()).inbox);
    expect(inbox).toHaveLength(1);
  });

  it('途中で落ちても、控えから台帳に入る', async () => {
    const id = await connectionId();
    const inbound = api.get(ChannelInboundService);
    const crash = jest
      .spyOn(inbound, 'process')
      .mockRejectedValueOnce(new Error('crash'));
    await expect(inbound.receive(id, wire({}))).rejects.toThrow('crash');
    crash.mockRestore();
    expect(await reservations()).toEqual([]);
    expect(await overview()).toMatchObject({ waitingInbound: 1 });
    await settle();
    expect(await reservations()).toHaveLength(1);
    expect(await overview()).toMatchObject({ waitingInbound: 0 });
  });

  // #2359 2 名 → 1 名 → 2 名。1 名の通知を台帳に入れている間に、最後の通知が届く
  describe('同じ予約の変更が続けて届く', () => {
    type Write = LedgerWriter['write'];
    let id: string;
    let inbound: ChannelInboundService;
    beforeEach(async () => {
      id = await connectionId();
      inbound = api.get(ChannelInboundService);
      await inbound.receive(id, wire({ version: 1, adults: 2 }));
    });
    afterEach(() => jest.restoreAllMocks());
    /** 次の 1 回の書き込みだけを差し替える */
    const onNextWrite = (replace: (write: Write) => Write) => {
      const writer = api.get(LedgerWriter);
      const write = writer.write.bind(writer);
      jest.spyOn(writer, 'write').mockImplementationOnce(replace(write));
    };
    /** 次の 1 回の «次に要る操作» の決定だけを差し替える */
    type NextStep = (...args: unknown[]) => Promise<unknown>;
    const onNextStep = (replace: (nextStep: NextStep) => NextStep) => {
      const steps = inbound as unknown as { nextStep: NextStep };
      const nextStep = steps.nextStep.bind(inbound);
      jest.spyOn(steps, 'nextStep').mockImplementationOnce(replace(nextStep));
    };
    const results = async () =>
      [...(await events())]
        .sort((a, b) => a.revision - b.revision)
        .map(({ result }) => result);

    it('書き込みが確定した直後に届いても、最後の姿になる', async () => {
      onNextWrite((write) => async (input) => {
        const result = await write(input);
        await inbound.receive(id, wire({ version: 3, adults: 2 }));
        return result;
      });
      await inbound.receive(id, wire({ version: 2, adults: 1 }));
      expect(await reservations()).toMatchObject([{ partySize: 2 }]);
      expect(await results()).toEqual(['processed', 'processed', 'processed']);
    });

    it('新しい通知が無いと確かめた後、確定する前に届いても、最後の姿になる', async () => {
      let last: Promise<unknown> | undefined;
      onNextWrite(
        (write) => (input) =>
          write({
            ...input,
            alongside: async (tx, written) => {
              await input.alongside?.(tx, written);
              let isDone = false;
              last = inbound
                .receive(id, wire({ version: 3, adults: 2 }))
                .finally(() => (isDone = true));
              const giveUpMs = Date.now() + 3_000;
              while (!isDone && !(await isLockAwaited())) {
                if (Date.now() > giveUpMs) {
                  throw new Error('最後の通知が、順番待ちにも完了にもならない');
                }
                await sleep(10);
              }
            },
          }),
      );
      await inbound.receive(id, wire({ version: 2, adults: 1 }));
      await last;
      expect(await reservations()).toMatchObject([{ partySize: 2 }]);
      expect(await results()).toEqual(['processed', 'processed', 'processed']);
    });

    // 台帳が先に 1 名になっていると、1 名の通知では台帳に書くものが無い
    describe('店が先に同じ人数へ直していた', () => {
      const correct = async () =>
        submit({
          type: 'reservation.update',
          id: (await reservations())[0].id,
          changes: { partySize: 1 },
          override: '電話で聞いた',
        });

      it('書くものが無いと決めた後、記録の前に届いても、最後の姿になる', async () => {
        await correct();
        onNextStep((nextStep) => async (...args) => {
          const step = await nextStep(...args);
          await inbound.receive(id, wire({ version: 3, adults: 2 }));
          return step;
        });
        await inbound.receive(id, wire({ version: 2, adults: 1 }));
        expect(await reservations()).toMatchObject([{ partySize: 2 }]);
        expect(await results()).toEqual(['processed', 'ignored', 'processed']);
      });

      it('書く直前に直していても、最後の姿になる', async () => {
        onNextWrite((write) => async (input) => {
          await correct();
          const result = await write(input);
          await inbound.receive(id, wire({ version: 3, adults: 2 }));
          return result;
        });
        await inbound.receive(id, wire({ version: 2, adults: 1 }));
        expect(await reservations()).toMatchObject([{ partySize: 2 }]);
        expect(await results()).toEqual(['processed', 'ignored', 'processed']);
      });
    });

    describe('書く直前に、店が別の日へ動かした', () => {
      const move = async () => moveToNextDay((await reservations())[0].id);

      it('動かした先の日に当て直す', async () => {
        onNextWrite((write) => async (input) => {
          await move();
          return write(input);
        });
        await inbound.receive(id, wire({ version: 2, adults: 3 }));
        expect(await reservations(nextDay(DATE))).toMatchObject([
          { startMs: store.at(18, 0, nextDay(DATE)), partySize: 3 },
        ]);
        expect(await results()).toEqual(['processed', 'processed']);
      });

      it('断られた所で落ちても、控えから入る', async () => {
        onNextWrite((write) => async (input) => {
          await move();
          await write(input);
          throw new Error('crash');
        });
        await expect(
          inbound.receive(id, wire({ version: 2, adults: 3 })),
        ).rejects.toThrow('crash');
        await settle();
        expect(await reservations(nextDay(DATE))).toMatchObject([
          { partySize: 3 },
        ]);
        expect(await results()).toEqual(['processed', 'processed']);
      });
    });

    it('同じ通知を 2 つの処理が扱っても、間に店が直した内容は消えない', async () => {
      onNextStep((nextStep) => async (...args) => {
        const { id: eventId } = await api.db.inbound_events.findFirstOrThrow({
          where: { connection_id: id, status: 'received' },
        });
        await inbound.process(eventId);
        await submit({
          type: 'reservation.update',
          id: (await reservations())[0].id,
          changes: { partySize: 4 },
          override: '電話で聞いた',
        });
        await moveToNextDay((await reservations())[0].id);
        return nextStep(...args);
      });
      await inbound.receive(id, wire({ version: 2, adults: 3 }));
      expect(await reservations(nextDay(DATE))).toMatchObject([
        { partySize: 4 },
      ]);
      expect(await results()).toEqual(['processed', 'processed']);
    });

    it('同じ日で断られ続けるものは、失敗と記録して受信箱に出す', async () => {
      jest.spyOn(api.get(LedgerWriter), 'write').mockResolvedValue({
        outcome: 'rejected',
        code: 'wrong_service_date',
        reason: null,
        warnings: [],
        seq: null,
        isRepeat: true,
      });
      await inbound.receive(id, wire({ version: 2, adults: 3 }));
      expect(await results()).toEqual(['processed', 'failed']);
      const inbox = Object.values((await store.readLedger()).inbox);
      expect(inbox.map(({ kind }) => kind)).toContain('correction');
    });

    it('取り消しを戻した所で落ちても、控えから残りの変更が入る', async () => {
      await inbound.receive(id, wire({ version: 2, state: 'CANCEL' }));
      onNextWrite((write) => async (input) => {
        await write(input);
        throw new Error('crash');
      });
      await expect(
        inbound.receive(id, wire({ version: 3, adults: 3 })),
      ).rejects.toThrow('crash');
      expect(await reservations()).toMatchObject([
        { status: 'confirmed', partySize: 2 },
      ]);
      await settle();
      expect(await reservations()).toMatchObject([{ partySize: 3 }]);
      expect(await results()).toEqual(['processed', 'processed', 'processed']);
    });
  });
});

// #2366 処理が途中で止まる・店の操作と通知がほぼ同時に重なる
describe('店の修正とサイトの変更が重なる', () => {
  let id: string;
  let inbound: ChannelInboundService;
  beforeEach(async () => {
    id = await connectionId();
    inbound = api.get(ChannelInboundService);
  });
  afterEach(() => jest.restoreAllMocks());
  type Write = LedgerWriter['write'];
  /** 次の 1 回の書き込みだけを差し替える */
  const onNextWrite = (replace: (write: Write) => Write) => {
    const writer = api.get(LedgerWriter);
    const write = writer.write.bind(writer) as Write;
    jest.spyOn(writer, 'write').mockImplementationOnce(replace(write));
  };
  const receive = (extra: Parameters<typeof wire>[0]) =>
    inbound.receive(id, wire(extra));
  /** 控えた所で処理が止まる。続きは settle が流す */
  const receiveAndStop = async (extra: Parameters<typeof wire>[0]) => {
    jest.spyOn(inbound, 'process').mockRejectedValueOnce(new Error('crash'));
    await expect(receive(extra)).rejects.toThrow('crash');
  };
  const find = async (externalId = 'S-1') =>
    api.db.reservations.findFirstOrThrow({
      where: { store_id: store.storeId, external_id: externalId },
    });
  const correct = async (
    changes: Extract<
      Parameters<TestStore['mutation']>[0],
      { type: 'reservation.update' }
    >['changes'],
    extra: Parameters<TestStore['mutation']>[1] = {},
  ) =>
    submit(
      {
        type: 'reservation.update',
        id: (await find()).id,
        changes,
        override: '電話で聞いた',
      },
      extra,
    );
  const press = async (
    action: 'cancel' | 'restore' | 'no_show' | 'undo_no_show',
  ) => submit({ type: 'reservation.action', id: (await find()).id, action });
  const moveBack = () => correct({ startMs: store.at(18) });
  const results = async () =>
    [...(await events())]
      .sort((a, b) => a.revision - b.revision)
      .map(({ result, reason }) => reason ?? result);
  const inboxOf = async (code: string) =>
    api.db.inbox_items.findMany({
      where: {
        store_id: store.storeId,
        payload: { path: ['code'], equals: code },
      },
    });
  const reconnect = async () => {
    await store.owner.call(
      'put',
      store.path('/channels/site-controller/status'),
      { status: 'disconnected' },
    );
    await store.owner.call('post', store.path('/channels/site-controller'), {
      adapter: 'practice',
    });
    id = await connectionId();
  };

  it('1. 止まっていた 2 通を、店が直した後に処理し直しても、店の人数が残る', async () => {
    await receive({ version: 1, adults: 2 });
    await receiveAndStop({ version: 2, adults: 3 });
    await receiveAndStop({ version: 3, adults: 2 });
    await correct({ partySize: 4 });
    await settle();
    expect(await find()).toMatchObject({ party_size: 4 });
    expect(await results()).toEqual([
      'processed',
      'older_revision',
      'processed',
    ]);
  });

  it('2. 初めて見るコースの通知が止まっていても、店が直した要望は消えない', async () => {
    await api.db.courses.create({
      data: { store_id: store.storeId, name: '季節の御膳' },
    });
    const plans = [{ code: 'plan-new', name: '季節の御膳コース', count: 2 }];
    await receive({ version: 1 });
    await correct({ guestRequest: '窓側の席を希望' });
    await receiveAndStop({ version: 2, plans });
    await receive({ version: 3, plans: [] });
    await settle();
    expect(await find()).toMatchObject({ guest_request: '窓側の席を希望' });
  });

  it('3. 店が先に直した後、最後の通知が先に届いても、サイトの最後の人数になる', async () => {
    await receive({ version: 1, adults: 2 });
    await correct({ partySize: 1 });
    await receive({ version: 3, adults: 2 });
    await receive({ version: 2, adults: 1 });
    expect(await find()).toMatchObject({ party_size: 2 });
    expect(await results()).toEqual([
      'processed',
      'older_revision',
      'processed',
    ]);
  });

  it('3. 取り消しの間に前の通知が遅れて届いても、店が取り消しを戻すと、サイトの最後の人数になる', async () => {
    await receive({ version: 1, adults: 2 });
    await correct({ partySize: 1 });
    await receive({ version: 3, adults: 2 });
    await press('cancel');
    await receive({ version: 2, adults: 1 });
    expect(await results()).toEqual([
      'processed',
      'already_cancelled',
      'processed',
    ]);
    await press('restore');
    await settle();
    expect(await find()).toMatchObject({ status: 'confirmed', party_size: 2 });
    expect(await results()).toEqual([
      'processed',
      'older_revision',
      'processed',
    ]);
  });

  it('4. 反映の途中に店が別の日へ動かして元に戻しても、反映される', async () => {
    await receive({ version: 1, adults: 2 });
    onNextWrite((write) => async (input) => {
      await moveToNextDay((await find()).id);
      onNextWrite((again) => async (next) => {
        await moveBack();
        return again(next);
      });
      return write(input);
    });
    await receive({ version: 2, adults: 3 });
    expect(await reservations()).toMatchObject([{ partySize: 3 }]);
    expect(await results()).toEqual(['processed', 'processed']);
    expect(await inboxOf('channel_rejected')).toEqual([]);
  });

  /** 変更を書く直前に、店が取り消す */
  const receiveWhileCancelling = async () => {
    await receive({ version: 1, adults: 2 });
    onNextWrite((write) => async (input) => {
      await press('cancel');
      return write(input);
    });
    await receive({ version: 2, adults: 3 });
  };

  it('5. 書く直前に店が取り消したら、«取り込み済み» にしない', async () => {
    await receiveWhileCancelling();
    expect(await find()).toMatchObject({ status: 'cancelled', party_size: 2 });
    expect(await results()).toEqual(['processed', 'already_cancelled']);
  });

  it('5. 店が取り消しを戻した後、同じ人数の次の通知で反映される', async () => {
    await receiveWhileCancelling();
    await press('restore');
    await receive({ version: 3, adults: 3, memo: '窓側で' });
    expect(await find()).toMatchObject({
      status: 'confirmed',
      party_size: 3,
      guest_request: '窓側で',
    });
  });

  it('5. 店が取り消しを戻すと、取り消しの間に届いた人数が、次の通知を待たずに入る', async () => {
    await receive({ version: 1, adults: 2 });
    await press('cancel');
    await receive({ version: 2, adults: 3 });
    await press('restore');
    await settle();
    expect(await find()).toMatchObject({ status: 'confirmed', party_size: 3 });
    expect(await results()).toEqual(['processed', 'processed']);
  });

  it('店が取り消しを戻しても、前につないでいた別のサイトの、同じ番号の通知は入れ直さない', async () => {
    await receive({ version: 1, adults: 2 });
    const other = await api.db.channel_connections.create({
      data: {
        store_id: store.storeId,
        kind: 'site_controller',
        adapter: 'other',
        mode: 'mock',
        status: 'disconnected',
        created_at: new Date(Date.now() - 60_000),
      },
    });
    await api.db.$executeRaw`
      INSERT INTO booking.inbound_events (connection_id, event_id, topic, payload, status, error)
      SELECT ${other.id}::uuid, 'other', topic, payload, 'ignored', 'already_cancelled'
      FROM booking.inbound_events WHERE connection_id = ${id}::uuid`;
    await press('cancel');
    await receive({ version: 2, adults: 3 });
    await press('restore');
    expect(
      await api.db.inbound_events.findMany({
        where: { connection_id: other.id },
        select: { status: true },
      }),
    ).toEqual([{ status: 'ignored' }]);
    await settle();
    expect(await find()).toMatchObject({ status: 'confirmed', party_size: 3 });
  });

  it('別のサイトに切り替えた後でも、取り消しを戻すと、前のサイトから取り消しの間に届いた人数が入る (#2405)', async () => {
    await receive({ version: 1, adults: 2 });
    await press('cancel');
    await receive({ version: 2, adults: 3 });
    await api.db.channel_connections.update({
      where: { id },
      data: { adapter: 'other', status: 'disconnected' },
    });
    await api.db.channel_connections.create({
      data: {
        store_id: store.storeId,
        kind: 'site_controller',
        adapter: 'practice',
        mode: 'mock',
        status: 'active',
        created_at: new Date(Date.now() + 60_000),
      },
    });
    jest
      .spyOn(api.get(ChannelLinks), 'adapterOf')
      .mockReturnValue(api.get(PracticeSiteAdapter));
    await press('restore');
    await settle();
    expect(await find()).toMatchObject({ status: 'confirmed', party_size: 3 });
  });

  it('6. 接続し直しても、店が直した人数は、サイトの別の変更で消えない', async () => {
    await receive({ version: 1, adults: 2 });
    await correct({ partySize: 4 });
    await reconnect();
    await receive({ version: 2, adults: 2, memo: '窓側で' });
    expect(await find()).toMatchObject({
      party_size: 4,
      guest_request: '窓側で',
    });
    await receive({ version: 3, adults: 3, memo: '窓側で' });
    expect(await find()).toMatchObject({ party_size: 3 });
  });

  it('6. つなぎ直す前に止まった古い通知は、つなぎ直した後の新しい通知を上書きしない', async () => {
    await receive({ version: 1, adults: 2 });
    await receiveAndStop({ version: 2, adults: 3 });
    await reconnect();
    await receive({ version: 3, adults: 4 });
    await settle();
    expect(await find()).toMatchObject({ party_size: 4 });
  });

  it('6. つなぎ直す前に届いた店の人数が次の通知に載っても、店が後で直した人数は消えない', async () => {
    await receive({ version: 1, adults: 2 });
    await correct({ partySize: 4 });
    await settle();
    await reconnect();
    await correct({ partySize: 3 });
    await receive({ version: 2, adults: 4, memo: '窓側で' });
    expect(await find()).toMatchObject({
      party_size: 3,
      guest_request: '窓側で',
    });
  });

  it('店が元に戻した修正は、サイトの変更を妨げない', async () => {
    await receive({ version: 1, adults: 2 });
    await receiveAndStop({ version: 2, adults: 3 });
    const command = {
      type: 'reservation.update',
      id: (await find()).id,
      changes: { partySize: 4 },
      override: '電話で聞いた',
    } as const;
    const batchId = randomUUID();
    await store.manager.call(
      'post',
      store.path('/mutations'),
      store.mutation(command, { mutationId: batchId }),
    );
    expect(await find()).toMatchObject({ party_size: 4 });
    await submit({ type: 'batch.undo', batchId });
    expect(await find()).toMatchObject({ party_size: 2 });
    await settle();
    expect(await find()).toMatchObject({ party_size: 3 });
  });

  describe('止まっていた客の変更より後に店が人数を直し、その修正を元に戻す', () => {
    let batchId: string;
    beforeEach(async () => {
      await receive({ version: 1, adults: 2 });
      await receiveAndStop({ version: 2, adults: 3 });
      batchId = randomUUID();
      await correct({ partySize: 4 }, { mutationId: batchId });
    });

    it('元に戻す前に通知を処理していても、客の人数が入り、サイトにも送る', async () => {
      const push = jest.spyOn(api.get(PracticeSiteAdapter), 'pushStatus');
      const { id: eventId } = await api.db.inbound_events.findFirstOrThrow({
        where: { connection_id: id, status: 'received' },
      });
      await inbound.process(eventId);
      expect(await find()).toMatchObject({ party_size: 4 });
      await submit({ type: 'batch.undo', batchId });
      await settle();
      expect(await find()).toMatchObject({ party_size: 3 });
      expect(push.mock.calls.map(([, update]) => update.partySize)).toEqual([
        3,
      ]);
      expect(await results()).toEqual(['processed', 'processed']);
    });

    it.each(['通知の前', '通知の後'])(
      'サイトへ届いていた店の人数が次の通知に載って戻っても、客が最後に変えた人数になる（元に戻すのは%s）',
      async (when) => {
        const push = jest.spyOn(api.get(PracticeSiteAdapter), 'pushStatus');
        await settle();
        const undo = () => submit({ type: 'batch.undo', batchId });
        if (when === '通知の前') await undo();
        await receive({ version: 3, adults: 4, memo: '窓側で' });
        if (when === '通知の後') {
          // 店が元に戻すまでは、店の人数が残る
          expect(await find()).toMatchObject({
            party_size: 4,
            guest_request: '窓側で',
          });
          await undo();
        }
        await settle();
        expect(await find()).toMatchObject({
          party_size: 3,
          guest_request: '窓側で',
        });
        expect(push.mock.calls.at(-1)?.[1]).toMatchObject({ partySize: 3 });
      },
    );
  });

  it('切れていた端末の修正が後から届いても、押した時刻より後のサイトの変更を残す', async () => {
    await receive({ version: 1, adults: 2 });
    const occurredMs = Date.now();
    await sleep(20);
    await receiveAndStop({ version: 2, adults: 3 });
    // 人数とは別の操作が先に入っていても、比べる時刻は変わらない
    await correct({ guestName: '見本 三郎' });
    await correct({ partySize: 4 }, { occurredMs });
    await settle();
    expect(await find()).toMatchObject({
      party_size: 3,
      guest_name: '見本 三郎',
    });
    expect(await inboxOf('changed')).toHaveLength(1);
  });

  it('断られた直後に店が人数を直して受け付けられるようになったら、決め直して反映する', async () => {
    await receive({ version: 1, adults: 2 });
    await correct({ partySize: 1 });
    onNextWrite((write) => async (input) => {
      const refused = await write(input);
      expect(refused.outcome).toBe('rejected');
      await correct({ partySize: 3 });
      return refused;
    });
    await receive({ version: 2, adults: 0, children: 2, memo: '窓側で' });
    expect(await find()).toMatchObject({
      party_size: 3,
      child_count: 2,
      guest_request: '窓側で',
    });
    expect(await results()).toEqual(['processed', 'processed']);
    expect(await inboxOf('channel_rejected')).toEqual([]);
  });

  describe('取り込み待ちの通知がある間に、店の変更をサイトへ送る', () => {
    const send = async () => {
      await api.db
        .$executeRaw`UPDATE booking.outbox SET next_attempt_at = now() WHERE status = 'pending' AND topic = 'channel.status' AND store_id = ${store.storeId}::uuid`;
      await api.get(OutboxDispatcher).drain();
    };
    const spyOnSent = () => {
      const push = jest.spyOn(api.get(PracticeSiteAdapter), 'pushStatus');
      return () =>
        push.mock.calls.map(([, { status, startMs, partySize }]) => ({
          status,
          startMs,
          partySize,
        }));
    };
    beforeEach(async () => {
      await receive({ version: 1, adults: 2 });
      await receiveAndStop({ version: 2, adults: 4 });
    });

    it('先に通知を台帳に入れ、変更前の人数を送らない', async () => {
      const sent = spyOnSent();
      await correct({ startMs: store.at(19) });
      await send();
      expect(sent()).toEqual([
        { status: 'confirmed', startMs: store.at(19), partySize: 4 },
      ]);
    });

    it('台帳に入らない間は送らず、入った後に送る', async () => {
      const sent = spyOnSent();
      await correct({ startMs: store.at(19) });
      jest.spyOn(inbound, 'process').mockRejectedValueOnce(new Error('crash'));
      await send();
      expect(sent()).toEqual([]);
      // サイトとは通信していない。«つながっていません» にしない
      expect(await overview()).toMatchObject({ status: 'active' });
      await settle();
      expect(sent()).toEqual([
        { status: 'confirmed', startMs: store.at(19), partySize: 4 },
      ]);
    });

    it('つなぎ直しても、前の接続で止まった通知を先に台帳に入れる', async () => {
      const sent = spyOnSent();
      await reconnect();
      await correct({ startMs: store.at(19) });
      await send();
      expect(sent()).toEqual([
        { status: 'confirmed', startMs: store.at(19), partySize: 4 },
      ]);
    });

    it('店の取り消しは、通知が台帳に入らなくても伝える', async () => {
      const sent = spyOnSent();
      await press('cancel');
      jest.spyOn(inbound, 'process').mockRejectedValue(new Error('crash'));
      await send();
      expect(sent()).toMatchObject([{ status: 'cancelled' }]);
    });
  });

  it('来店なしの予約に届いた変更は «取り込み済み» にせず、受信箱に 1 回だけ出す', async () => {
    await receive({ version: 1, adults: 2 });
    await api.db
      .$executeRaw`UPDATE booking.reservations SET status = 'no_show' WHERE store_id = ${store.storeId}::uuid`;
    await receive({ version: 2, adults: 3 });
    await receive({ version: 3, adults: 3, memo: '窓側で' });
    expect(await results()).toEqual([
      'processed',
      'rejected_by_ledger',
      'processed',
    ]);
    expect(await inboxOf('changed_after_end')).toHaveLength(1);
    await press('undo_no_show');
    await receive({ version: 4, adults: 3, memo: '静かな席で' });
    expect(await find()).toMatchObject({
      status: 'confirmed',
      party_size: 3,
      guest_request: '静かな席で',
    });
  });

  it('初めて見るコースを逆の順に含む 2 通が同時に届いても、互いに待ち合わない', async () => {
    const plans = ['new-a', 'new-m', 'new-z'].map((code) => ({
      code,
      name: code,
      count: 1,
    }));
    let isDone = false;
    let both: Promise<unknown> | undefined;
    await api.db.$transaction(async (tx) => {
      // どちらの通知も、真ん中のコースより先へ進めなくする
      await tx.channel_mappings.create({
        data: { connection_id: id, kind: 'course', external_id: 'new-m' },
      });
      both = Promise.all([
        receive({ no: 'S-1', plans }),
        receive({ no: 'S-2', plans: [...plans].reverse() }),
      ]).finally(() => (isDone = true));
      const giveUpMs = Date.now() + 3_000;
      while ((await countLockWaits()) < 2) {
        if (Date.now() > giveUpMs) throw new Error('2 通が順番待ちにならない');
        await sleep(10);
      }
    });
    let wasDeadlocked = false;
    while (!isDone) wasDeadlocked = (await isDeadlocked()) || wasDeadlocked;
    await both;
    expect(wasDeadlocked).toBe(false);
    expect(await reservations()).toHaveLength(2);
  });

  // 読んでから書くまでの間に、店の操作が入る
  it('対応表を自動で結び付ける間に、店の人が選んだ対応は消えない', async () => {
    const links = api.get(ChannelLinks);
    const where = { connection_id: id, external_id: 'plan-new' };
    const plans = [{ code: 'plan-new', name: '季節の御膳コース', count: 2 }];
    const chosen = await api.db.courses.create({
      data: { store_id: store.storeId, name: '店の人が選ぶコース' },
    });
    await receive({ version: 1, plans });
    await api.db.courses.create({
      data: { store_id: store.storeId, name: '季節の御膳' },
    });
    const mappings = links.mappings.bind(links) as typeof links.mappings;
    jest.spyOn(links, 'mappings').mockImplementationOnce(async (...args) => {
      const read = await mappings(...args);
      const { id: mappingId } = await api.db.channel_mappings.findFirstOrThrow({
        where,
      });
      const path = `/channels/site-controller/mappings/${mappingId}`;
      await store.owner.call('put', store.path(path), {
        internalId: chosen.id,
      });
      return read;
    });
    await links.saveCatalog(
      { connectionId: id, storeId: store.storeId },
      {
        seatTypes: [],
        courses: [{ code: 'plan-new', name: '季節の御膳コース' }],
      },
    );
    expect(
      await api.db.channel_mappings.findFirstOrThrow({ where }),
    ).toMatchObject({ internal_id: chosen.id, mapped_by: 'manual' });
  });

  it('解除と同時に押した «再開» で、解除した接続は戻らない', async () => {
    const links = api.get(ChannelLinks);
    const get = links.get.bind(links) as typeof links.get;
    const path = store.path('/channels/site-controller/status');
    jest.spyOn(links, 'get').mockImplementationOnce(async (storeId) => {
      const read = await get(storeId);
      await store.owner.call('put', path, { status: 'disconnected' });
      return read;
    });
    const resumed = await store.owner.call('put', path, { status: 'active' });
    expect(resumed.code).toBe('CHANNEL_NOT_CONNECTED');
    expect(await overview()).toBeNull();
  });

  it('解除と照合が重なっても、解除した接続の知らせは受信箱に残らない', async () => {
    const row = await api.db.channel_connections.findUniqueOrThrow({
      where: { id },
    });
    await store.owner.call(
      'put',
      store.path('/channels/site-controller/status'),
      { status: 'disconnected' },
    );
    await api.get(ChannelNotices).raise(row, 'channel_mismatch', 1, {});
    expect(await inboxOf('channel_mismatch')).toEqual([]);
  });

  it('読めない電文が同時に 2 通届いても、受信箱には 1 件', async () => {
    await Promise.allSettled([
      inbound.receive(id, { nonsense: 1 }),
      inbound.receive(id, { nonsense: 2 }),
    ]);
    expect(await inboxOf('channel_unreadable')).toHaveLength(1);
  });
});

/**
 * #2366 店の変更がサイトへ届くと、サイトの次の通知はその内容を載せて戻る。
 * 届いた内容と違う項目だけが、客がサイトで変えた項目である
 */
describe('店の変更がサイトへ届いた後の通知', () => {
  let booking: PracticeSite['bookings'][number];
  beforeEach(async () => {
    booking = await book();
  });
  afterEach(() => jest.restoreAllMocks());
  type Changes = { partySize?: number; startMs?: number; staffNote?: string };
  /** 店の人が直す。送信は 1 分後なので、settle を呼ぶまでサイトには届かない */
  const correct = async (changes: Changes) => {
    const mutationId = randomUUID();
    const reply = await store.manager.call<{
      results: { reason: unknown }[];
    }>(
      'post',
      store.path('/mutations'),
      store.mutation(
        {
          type: 'reservation.update',
          id: booking.reservationId!,
          changes,
          override: '電話で聞いた',
        },
        { mutationId },
      ),
    );
    expect(reply.data.results[0].reason).toBeNull();
    return mutationId;
  };
  /** 客がサイトで変える。サイトがいま持っている内容の、指定した項目だけが変わる */
  const change = (changes: { partySize?: number; startMs?: number }) =>
    act({ type: 'change', externalId: booking.externalId, ...changes });
  const onSite = async () => {
    const [{ startMs, partySize }] = (await site()).bookings;
    return { startMs, partySize };
  };
  /** 台帳とサイトの両方が、この内容になっている。毎時の照合も、食い違いを見つけない */
  const expectBoth = async (startMs: number, partySize: number) => {
    expect(await reservations()).toMatchObject([{ startMs, partySize }]);
    await settle();
    expect(await reservations()).toMatchObject([{ startMs, partySize }]);
    expect(await onSite()).toEqual({ startMs, partySize });
    await api.db
      .$executeRaw`UPDATE booking.reservations SET updated_at = updated_at - interval '5 minutes' WHERE store_id = ${store.storeId}::uuid`;
    const { data } = await store.staff.call<ChannelOverview>(
      'post',
      store.path('/channels/site-controller/check'),
    );
    expect(data.siteController!.lastCheck).toMatchObject({
      resent: 0,
      mismatchCount: 0,
    });
  };

  describe('店が送信の後にもう一度直し、その変更はまだ届いていない', () => {
    it('客がサイトで時刻だけを変えても、店の最後の人数が残る', async () => {
      await correct({ partySize: 4 });
      await settle();
      expect(await onSite()).toMatchObject({ partySize: 4 });
      await correct({ partySize: 3 });
      await change({ startMs: store.at(19) });
      await expectBoth(store.at(19), 3);
    });

    it('客がサイトで人数だけを変えても、店の最後の時刻が残る', async () => {
      await correct({ startMs: store.at(19) });
      await settle();
      await correct({ startMs: store.at(20) });
      await change({ partySize: 3 });
      await expectBoth(store.at(20), 3);
    });

    it('通信できない間でも、店の最後の人数が残る', async () => {
      await correct({ partySize: 4 });
      await settle();
      await act({ type: 'outage', isDown: true });
      await correct({ partySize: 3 });
      await settle();
      await change({ startMs: store.at(19) });
      expect(await reservations()).toMatchObject([
        { startMs: store.at(19), partySize: 3 },
      ]);
      await act({ type: 'outage', isDown: false });
      await expectBoth(store.at(19), 3);
    });

    it('送信済みの修正を «元に戻す» で取り消しても、戻した人数が残る', async () => {
      const batchId = await correct({ partySize: 4 });
      await settle();
      await submit({ type: 'batch.undo', batchId });
      await change({ startMs: store.at(19) });
      await expectBoth(store.at(19), 2);
    });

    it('客がサイトで人数を変えたら、サイトの人数になる', async () => {
      await correct({ partySize: 4 });
      await settle();
      await correct({ partySize: 3 });
      await change({ partySize: 1 });
      await expectBoth(store.at(18), 1);
    });
  });

  describe('客がサイトで、店が直す前の値に戻す', () => {
    it('店の人数が届いていれば、客が戻した人数になり、受信箱に出る', async () => {
      await correct({ partySize: 4 });
      await settle();
      await change({ partySize: 2 });
      const inbox = Object.values((await store.readLedger()).inbox);
      expect(inbox.map(({ kind }) => kind)).toContain('changed');
      await expectBoth(store.at(18), 2);
    });

    it('店の時刻が届いていれば、客が戻した時刻になる', async () => {
      await correct({ startMs: store.at(19) });
      await settle();
      await change({ startMs: store.at(18) });
      await expectBoth(store.at(18), 2);
    });

    it('店の人数が届いていなければ、店の人数が残る', async () => {
      await correct({ partySize: 4 });
      await change({ partySize: 2, startMs: store.at(19) });
      await expectBoth(store.at(19), 4);
    });
  });

  it('店の変更が届いた後に、客が店の前の人数へ変えたら、その人数になる', async () => {
    await correct({ partySize: 4 });
    await settle();
    await correct({ partySize: 3 });
    await settle();
    await change({ partySize: 4 });
    await expectBoth(store.at(18), 4);
  });

  describe('送信の結果が分からない', () => {
    const push = () => jest.spyOn(api.get(PracticeSiteAdapter), 'pushStatus');
    // 送信が失敗した後は、続く在庫の送信が成功した時点で、待っている店の変更もすぐに送り直す。
    // 客の変更と同時に進むと結果が決まらないので、settle を呼ぶまで送らない
    beforeEach(() => {
      jest.spyOn(api.get(OutboxDispatcher), 'kick').mockReturnValue();
    });

    it('届いた後に返事が失われても、次の通知を客の変更と取り違えない', async () => {
      const adapter = api.get(PracticeSiteAdapter);
      const pushStatus = adapter.pushStatus.bind(
        adapter,
      ) as typeof adapter.pushStatus;
      push().mockImplementationOnce(async (...args) => {
        await pushStatus(...args);
        throw new Error('no reply');
      });
      await correct({ partySize: 4 });
      await sendOnce();
      expect(await onSite()).toMatchObject({ partySize: 4 });
      await correct({ partySize: 3 });
      await change({ startMs: store.at(19) });
      await expectBoth(store.at(19), 3);
    });

    it('届く前に返事が失われても、次の通知を客の変更と取り違えない', async () => {
      push().mockRejectedValueOnce(new Error('no reply'));
      await correct({ partySize: 4 });
      await sendOnce();
      expect(await onSite()).toMatchObject({ partySize: 2 });
      await correct({ partySize: 3 });
      await change({ startMs: store.at(19) });
      await expectBoth(store.at(19), 3);
    });

    it('届かなかったと分かっていれば、客が同じ人数へ変えたことを見落とさない', async () => {
      await act({ type: 'outage', isDown: true });
      await correct({ partySize: 4 });
      await sendOnce();
      await correct({ partySize: 3 });
      await change({ partySize: 4 });
      expect(await reservations()).toMatchObject([{ partySize: 4 }]);
      await act({ type: 'outage', isDown: false });
      await expectBoth(store.at(18), 4);
    });

    it('返事を待つ間に次の通知が届いても、客の変更と取り違えない', async () => {
      const adapter = api.get(PracticeSiteAdapter);
      const pushStatus = adapter.pushStatus.bind(
        adapter,
      ) as typeof adapter.pushStatus;
      push().mockImplementationOnce(async (...args) => {
        await pushStatus(...args);
        await correct({ partySize: 3 });
        await change({ startMs: store.at(19) });
      });
      await correct({ partySize: 4 });
      await sendOnce();
      expect(await reservations()).toMatchObject([
        { startMs: store.at(19), partySize: 3 },
      ]);
      await expectBoth(store.at(19), 3);
    });

    /** 店の変更の送信を、いま 1 回だけ試す */
    const sendOnce = async () => {
      await api.db
        .$executeRaw`UPDATE booking.outbox SET next_attempt_at = now() WHERE status = 'pending' AND topic = 'channel.status' AND store_id = ${store.storeId}::uuid`;
      await api.get(OutboxDispatcher).drain();
    };
  });
});

describe('サイトへ送る', () => {
  it('つなぐと売る日の全部が届き、予約が入った分だけ減る', async () => {
    const before = (await stockAt(18))!;
    expect(before).toMatchObject({ minParty: 1, maxParty: 4 });
    expect((await site()).inventory.length).toBeGreaterThan(30);
    await submit(store.newReservation());
    await settle();
    expect((await stockAt(18))!.remaining).toBe(before.remaining - 1);
  });

  it('止めると満席に見せ、届いた予約は受ける。再開で戻る', async () => {
    const setStatus = (status: string) =>
      store.owner.call('put', store.path('/channels/site-controller/status'), {
        status,
      });
    await setStatus('paused');
    await settle();
    expect(await stockAt(18)).toBeUndefined();
    await book();
    await settle();
    expect(await reservations()).toHaveLength(1);
    expect(await stockAt(18)).toBeUndefined();
    await setStatus('active');
    await settle();
    expect(await stockAt(18)).toBeDefined();
  });

  it('店で取り消した予約がサイトに伝わり、サイトの古い変更では生き返らない', async () => {
    const booking = await book();
    await submit({
      type: 'reservation.action',
      id: booking.reservationId!,
      action: 'cancel',
    });
    await settle();
    expect((await site()).bookings).toMatchObject([
      { storeStatus: 'cancelled' },
    ]);
    await act({
      type: 'change',
      externalId: booking.externalId,
      partySize: 4,
    });
    expect(await reservations()).toMatchObject([{ status: 'cancelled' }]);
    expect((await events())[0]).toMatchObject({ reason: 'already_cancelled' });
  });

  it('相手が落ちている間は控えておき、戻ったら送る', async () => {
    const before = (await stockAt(18))!;
    await act({ type: 'outage', isDown: true });
    await submit(store.newReservation());
    await settle();
    expect(await overview()).toMatchObject({
      status: 'error',
      lastError: 'unreachable',
      waitingOutbound: 1,
    });
    expect(await stockAt(18)).toEqual(before);
    // あきらめた分も、つながり直したら送り直す
    await api.db
      .$executeRaw`UPDATE booking.outbox SET status = 'failed' WHERE store_id = ${store.storeId}::uuid AND status = 'pending'`;
    await act({ type: 'outage', isDown: false });
    await submit(store.newReservation({ startMs: store.at(21) }));
    await settle();
    expect(await overview()).toMatchObject({
      status: 'active',
      lastError: null,
      waitingOutbound: 0,
    });
    expect((await stockAt(18))!.remaining).toBe(before.remaining - 1);
  });

  it('臨時休業を入れると、その日は満席になる', async () => {
    expect((await stockAt(18))!.remaining).toBeGreaterThan(0);
    const saved = await store.manager.call(
      'post',
      store.path('/special-days'),
      {
        dates: [DATE],
        kind: 'closed',
        slots: [],
        note: '設備の点検',
        publicNote: '臨時休業',
        acknowledgedReservations: 0,
      },
    );
    expect(saved.status).toBe(201);
    await settle();
    expect((await stockAt(18))?.remaining ?? 0).toBe(0);
    expect(
      await api.db.outbox.count({
        where: { store_id: store.storeId, status: { not: 'sent' } },
      }),
    ).toBe(0);
  });

  it('席を直した店と、日が変わった店だけを見回りが送り直す', async () => {
    const sweep = () => api.get(ChannelOutboundService).sweep();
    const isMine = async () =>
      (await api.db.outbox.count({
        where: { store_id: store.storeId, status: 'pending' },
      })) > 0;
    await sweep();
    expect(await isMine()).toBe(false);
    await api
      .get(BusinessTransaction)
      .run((tx) =>
        api
          .get(LedgerWriter)
          .noteStructureChange(tx, store.storeId, 'table', store.tableIds[0]),
      );
    const { queued } = await sweep();
    expect(queued).toBeGreaterThan(0);
    await settle();
    await sweep();
    expect(await isMine()).toBe(false);
  });
});

describe('つなぐ・対応表・権限', () => {
  it('名前が同じ席は自動で結び付き、選び直すと人の選択が残る', async () => {
    const path = store.path('/channels/site-controller/mappings');
    const { data } = await store.owner.call<ChannelMappings>('get', path);
    expect(data.items).toMatchObject([
      { kind: 'seat_type', externalId: 'seat-1', mappedBy: 'auto' },
      { kind: 'course', externalId: 'plan-x', internalId: null },
    ]);
    expect(data.items[0].internalId).toBe(data.options.seat_type[0].id);
    expect(await overview()).toMatchObject({ unmapped: 1 });
    const saved = await store.owner.call<ChannelMappings>(
      'put',
      `${path}/${data.items[1].id}`,
      { internalId: null },
    );
    expect(saved.data.items[1]).toMatchObject({ mappedBy: 'manual' });
    expect(await overview()).toMatchObject({ unmapped: 0 });
    const wrong = await store.owner.call('put', `${path}/${data.items[1].id}`, {
      internalId: randomUUID(),
    });
    expect(wrong.status).toBe(400);
  });

  it('お試しの相手は、練習用の店だけ。二重にはつなげない', async () => {
    const again = await store.owner.call(
      'post',
      store.path('/channels/site-controller'),
      { adapter: 'practice' },
    );
    expect(again.code).toBe('CHANNEL_ALREADY_CONNECTED');
    const real = await createTestStore(api);
    await passSecondFactor(api, real.owner);
    const { data } = await real.owner.call<ChannelOverview>(
      'get',
      real.path('/channels'),
    );
    expect(data).toEqual({ siteController: null, adapters: [] });
    const refused = await real.owner.call(
      'post',
      real.path('/channels/site-controller'),
      { adapter: 'practice' },
    );
    expect(refused.status).toBe(400);
    expect((await real.owner.call('get', real.path(SITE))).code).toBe(
      'CHANNEL_NOT_CONNECTED',
    );
  });

  it('つなぐ・止めるは管理者から。切ったあとも、つなぎ直せる', async () => {
    const path = store.path('/channels/site-controller/status');
    const paused = { status: 'paused' };
    expect((await store.manager.call('put', path, paused)).status).toBe(403);
    await book();
    await store.owner.call('put', path, { status: 'disconnected' });
    expect(await overview()).toBeNull();
    const connected = await store.owner.call<ChannelOverview>(
      'post',
      store.path('/channels/site-controller'),
      { adapter: 'practice' },
    );
    expect(connected.data.siteController).toMatchObject({ status: 'active' });
    expect(await reservations()).toHaveLength(1);
  });

  it('お客様の情報を消すと、届いた控えからも消える', async () => {
    const booking = await book({ request: '静かな席' });
    await settle();
    const row = await api.db.reservations.findUniqueOrThrow({
      where: { id: booking.reservationId! },
    });
    expect(row.guest_id).not.toBeNull();
    // 先の予約が残っている客は消せない
    await act({ type: 'cancel', externalId: booking.externalId });
    const erased = await store.owner.call(
      'post',
      store.path(`/guests/${row.guest_id}/erase`),
      { confirmName: guest.guestName },
    );
    expect([erased.status, erased.code]).toEqual([200, null]);
    const kept = await api.db.inbound_events.findMany({
      where: { connection_id: await connectionId() },
    });
    expect(JSON.stringify(kept)).not.toMatch(/見本 太郎|9012340000|静かな席/);
    expect(await events()).toHaveLength(2);
  });
});

/** 同じ予約の順番を待っている処理があるか */
const isLockAwaited = async (): Promise<boolean> => {
  const [row] = await api.db.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM pg_locks l JOIN pg_database d ON d.oid = l.database
      WHERE d.datname = current_database() AND l.locktype = 'advisory' AND NOT l.granted) AS found`;
  return row.found;
};
/** 行・順番の空きを待っている処理の数 */
const countLockWaits = async (): Promise<number> => {
  const [row] = await api.db.$queryRaw<{ count: number }[]>`
    SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`;
  return row.count;
};
/** 互いに待ち合っている処理があるか。DB は 1 秒待ってから片方を巻き戻すので、それまでは見える */
const isDeadlocked = async (): Promise<boolean> => {
  const [row] = await api.db.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM pg_stat_activity a JOIN pg_stat_activity b ON b.pid = ANY (pg_blocking_pids(a.pid))
      WHERE a.datname = current_database() AND a.pid = ANY (pg_blocking_pids(b.pid))) AS found`;
  return row.found;
};
const nextDay = (date: string) =>
  new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
const wire = (extra: {
  no?: string;
  version?: number;
  state?: string;
  adults?: number;
  children?: number;
  visit_at?: string;
  memo?: string;
  plans?: { code: string; name: string; count: number }[];
}) => ({
  message_id: randomUUID(),
  reservation: {
    no: 'S-1',
    version: 1,
    state: 'OPEN',
    site_name: null,
    visit_at: new Date(store.at(18)).toISOString(),
    adults: 2,
    children: 0,
    seat_code: null,
    plans: [],
    customer: { name: '見本 次郎', tel: null, mail: null, lang: 'ja' },
    memo: null,
    ...extra,
  },
});
