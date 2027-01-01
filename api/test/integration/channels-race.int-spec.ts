import { setTimeout as sleep } from 'node:timers/promises';
import type { ChannelOverview } from '@shared/contracts/channels';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import { addDays } from '@shared/domain/serviceDate';
import { OutboxDispatcher } from '../../src/core/ledger';
import { ChannelInboundService } from '../../src/v1/business/channels/channel-inbound.service';
import { startTestApi, type TestApi } from './support/api';
import {
  createTestStore,
  DATE,
  passSecondFactor,
  type TestStore,
} from './support/store';

/**
 * #2366 店の操作とサイトの通知を同時に流し、途中で処理を止めても、台帳が «あるべき姿» になることを確かめる。
 * どの順に重なっても結果が 1 つに決まる筋書きだけを使う。乱数は種を固定し、落ちたときに同じ操作を流し直せる
 */
const BOOKINGS = 48;
const LANES = 8;
const DAYS = 20;
/** 控えた所で止まる割合 */
const STOPPED = 0.35;

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
afterEach(() => jest.restoreAllMocks());

type Shape = {
  status: string;
  partySize: number;
  startMs: number;
  memo: string | null;
};
type Booking = {
  id: string;
  startMs: number;
  /** サイトの通知 1 通。届く順は決めない */
  notify: (version: number, extra?: Notice) => Promise<void>;
  /** 控えた所で必ず止まる */
  notifyAndStop: (version: number, extra?: Notice) => Promise<void>;
  correct: (changes: { partySize?: number; startMs?: number }) => Promise<void>;
  press: (action: 'cancel' | 'restore') => Promise<void>;
};
type Notice = { adults?: number; memo?: string };

const confirmed = (
  { startMs }: Booking,
  partySize: number,
  memo: string | null = null,
): Shape => ({ status: 'confirmed', partySize, startMs, memo });

/** 最初の予約は 2 名で、要望は無い */
const STORIES: readonly ((
  booking: Booking,
  random: () => number,
) => Promise<Shape>)[] = [
  // サイトは要望だけを変える。店が直した人数は残る
  async (booking, random) => {
    await Promise.all([
      ...shuffled([2, 3, 4], random).map((version) =>
        booking.notify(version, { memo: `要望 ${version}` }),
      ),
      booking
        .correct({ partySize: 3 })
        .then(() => booking.correct({ partySize: 4 })),
    ]);
    return confirmed(booking, 4, '要望 4');
  },
  // 店が直した後に、サイトで変わって元に戻る。その間に、店が日を動かす
  async (booking, random) => {
    await booking.correct({ partySize: 1 });
    const startMs = booking.startMs + 24 * 60 * 60_000;
    await Promise.all([
      ...shuffled([2, 3], random).map((version) =>
        booking.notify(version, { adults: version === 2 ? 1 : 2 }),
      ),
      booking
        .correct({ startMs })
        .then(() => booking.correct({ startMs: booking.startMs }))
        .then(() => booking.correct({ startMs })),
    ]);
    return { ...confirmed(booking, 2), startMs };
  },
  // 止まっていた通知の後に店が直し、次の通知と一緒に処理し直す
  async (booking) => {
    await booking.notifyAndStop(2, { adults: 3 });
    await booking.notifyAndStop(3, { adults: 2 });
    await booking.correct({ partySize: 4 });
    await booking.notify(4, { memo: '要望 4' });
    return confirmed(booking, 4, '要望 4');
  },
  // 店が取り消して戻す間に、サイトで人数が変わる
  async (booking, random) => {
    await Promise.all([
      booking.press('cancel').then(() => booking.press('restore')),
      ...shuffled([2, 3], random).map((version) =>
        booking.notify(version, { adults: version }),
      ),
    ]);
    return confirmed(booking, 3);
  },
  // 店が直した後に、サイトで変わって元に戻る。その間に、店が取り消して戻す
  async (booking, random) => {
    await booking.correct({ partySize: 1 });
    await Promise.all([
      booking.press('cancel').then(() => booking.press('restore')),
      ...shuffled([2, 3], random).map((version) =>
        booking.notify(version, { adults: version === 2 ? 1 : 2 }),
      ),
    ]);
    return confirmed(booking, 2);
  },
  // 店が取り消した予約は、サイトの変更で生き返らない
  async (booking, random) => {
    await Promise.all([
      booking.press('cancel'),
      ...shuffled([2, 3], random).map((version) => booking.notify(version)),
    ]);
    return { ...confirmed(booking, 2), status: 'cancelled' };
  },
];

it.each([20261231, 48271, 7919])(
  '店の操作と通知を同時に流しても、不一致が無い（種 %i）',
  async (seed) => {
    const random = randomOf(seed);
    const store = await createTestStore(api, { isDemo: true, tables: 12 });
    await passSecondFactor(api, store.owner);
    const connected = await store.owner.call<ChannelOverview>(
      'post',
      store.path('/channels/site-controller'),
      { adapter: 'practice' },
    );
    const connectionId = connected.data.siteController!.id;
    const inbound = api.get(ChannelInboundService);
    const process = inbound.process.bind(inbound);
    const stopping = new Set<string>();
    jest.spyOn(inbound, 'process').mockImplementation(async (id) => {
      const { event_id: eventId } =
        await api.db.inbound_events.findUniqueOrThrow({ where: { id } });
      if (stopping.delete(eventId)) throw new Error('stopped');
      return process(id);
    });

    const open = async (index: number): Promise<Booking> => {
      const startMs = store.at(
        17 + (index % 4),
        0,
        addDays(DATE, Math.floor(random() * DAYS)),
      );
      const send = async (
        version: number,
        { adults = 2, memo }: Notice,
        isStopped: boolean,
      ) => {
        const messageId = `m-${index}-${version}`;
        if (isStopped) stopping.add(messageId);
        await inbound
          .receive(
            connectionId,
            wireOf(messageId, index, {
              version,
              adults,
              memo: memo ?? null,
              visit_at: new Date(startMs).toISOString(),
            }),
          )
          .catch((error: Error) => {
            if (error.message !== 'stopped') throw error;
          });
      };
      await send(1, {}, false);
      const { id } = await api.db.reservations.findFirstOrThrow({
        where: { store_id: store.storeId, external_id: `R-${index}` },
      });
      return {
        id,
        startMs,
        notify: async (version, extra = {}) => {
          const isStopped = random() < STOPPED;
          await sleep(random() * 40);
          await send(version, extra, isStopped);
        },
        notifyAndStop: (version, extra = {}) => send(version, extra, true),
        correct: (changes) =>
          submit(store, {
            type: 'reservation.update',
            id,
            changes,
            override: '電話で聞いた',
          }),
        press: (action) =>
          submit(store, { type: 'reservation.action', id, action }),
      };
    };

    const expected = new Map<string, Shape>();
    const indexes = Array.from({ length: BOOKINGS }, (_, index) => index);
    await Promise.all(
      Array.from({ length: LANES }, async () => {
        for (let at = indexes.shift(); at !== undefined; at = indexes.shift()) {
          const booking = await open(at);
          const story = STORIES[at % STORIES.length];
          // ほかの予約の処理が動いている間に、止まった通知の続きも流す
          const shape = await story(booking, random);
          expected.set(booking.id, shape);
          await resume(store);
        }
      }),
    );
    await resume(store);

    const rows = await api.db.reservations.findMany({
      where: { store_id: store.storeId },
    });
    const mismatches = rows.flatMap((row) => {
      const shape: Shape = {
        status: row.status,
        partySize: row.party_size,
        startMs: row.start_at.getTime(),
        memo: row.guest_request,
      };
      const wanted = expected.get(row.id);
      const isSame = JSON.stringify(shape) === JSON.stringify(wanted);
      return isSame ? [] : [{ externalId: row.external_id, shape, wanted }];
    });
    expect(mismatches).toEqual([]);
    expect(rows).toHaveLength(BOOKINGS);
    // 取り込み待ち・登録できなかったものが残っていない
    expect(
      await api.db.inbound_events.count({
        where: {
          connection_id: connectionId,
          status: { in: ['received', 'failed'] },
        },
      }),
    ).toBe(0);
    expect(
      await api.db.inbox_items.count({
        where: { store_id: store.storeId, kind: 'correction' },
      }),
    ).toBe(0);
  },
  300_000,
);

/** 店の人の操作 1 つ */
async function submit(store: TestStore, command: LedgerCommand) {
  const { id } = command as { id: string };
  const row = await api.db.reservations.findUniqueOrThrow({ where: { id } });
  const startMs =
    command.type === 'reservation.update'
      ? command.changes.startMs
      : row.start_at.getTime();
  const reply = await store.manager.call(
    'post',
    store.path('/mutations'),
    store.mutation(command, {
      serviceDate: startMs
        ? dateOf(startMs)
        : row.service_date.toISOString().slice(0, 10),
    }),
  );
  expect(reply.data?.results?.[0]?.reason).toBeNull();
}
/** 止まった通知の続きを、再試行の時刻を待たずに流す */
async function resume(store: TestStore) {
  for (let index = 0; index < 10; index++) {
    await api.db.$executeRaw`
      UPDATE booking.outbox SET next_attempt_at = now() WHERE status = 'pending' AND store_id = ${store.storeId}::uuid`;
    if ((await api.get(OutboxDispatcher).drain()) === 0) return;
  }
}

const dateOf = (ms: number) =>
  new Date(ms + 9 * 60 * 60_000).toISOString().slice(0, 10);
function randomOf(start: number): () => number {
  let seed = start;
  return () => {
    seed = (seed * 48271) % 2147483647;
    return seed / 2147483647;
  };
}
function shuffled<T>(items: readonly T[], random: () => number): T[] {
  return items
    .map((item) => ({ item, key: random() }))
    .sort((a, b) => a.key - b.key)
    .map(({ item }) => item);
}
const wireOf = (
  messageId: string,
  index: number,
  extra: {
    version: number;
    adults: number;
    memo: string | null;
    visit_at: string;
  },
) => ({
  message_id: messageId,
  reservation: {
    no: `R-${index}`,
    state: 'OPEN',
    site_name: null,
    children: 0,
    seat_code: null,
    plans: [],
    customer: { name: `見本 ${index}`, tel: null, mail: null, lang: 'ja' },
    ...extra,
  },
});
