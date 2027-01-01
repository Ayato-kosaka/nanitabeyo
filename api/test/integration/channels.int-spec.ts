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
import { ChannelOutboundService } from '../../src/v1/business/channels/channel-outbound.service';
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
const submit = async (
  command: Parameters<TestStore['mutation']>[0],
  serviceDate = DATE,
) => {
  const reply = await store.manager.call(
    'post',
    store.path('/mutations'),
    store.mutation(command, { serviceDate }),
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
      await submit(
        store.newReservation({ startMs, partySize: 4 }),
        nextDay(DATE),
      );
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
const nextDay = (date: string) =>
  new Date(Date.parse(date) + 86_400_000).toISOString().slice(0, 10);
const wire = (extra: {
  version?: number;
  state?: string;
  adults?: number;
  visit_at?: string;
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
