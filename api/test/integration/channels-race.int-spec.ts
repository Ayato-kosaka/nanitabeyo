import { setTimeout as sleep } from 'node:timers/promises';
import type {
  ChannelBooking,
  ChannelOverview,
} from '@shared/contracts/channels';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import { addDays } from '@shared/domain/serviceDate';
import { OutboxDispatcher } from '../../src/core/ledger';
import {
  ChannelInboundService,
  LISTED,
} from '../../src/v1/business/channels/channel-inbound.service';
import { ChannelReconcileService } from '../../src/v1/business/channels/channel-reconcile.service';
import type { SiteStatusUpdate } from '../../src/v1/business/channels/site-controller.adapter';
import { PracticeSiteAdapter } from '../../src/v1/mock/site-controller/practice-site.adapter';
import { startTestApi, type TestApi } from './support/api';
import {
  createTestStore,
  DATE,
  passSecondFactor,
  type TestStore,
} from './support/store';

/**
 * #2366 店の操作とサイトの通知を同時に流し、途中で処理を止めても、台帳とサイトが «あるべき姿» になることを確かめる。
 * サイトは、店の変更が届くとその内容を持ち、次の通知に載せて戻す。
 * どの順に重なっても結果が 1 つに決まる筋書きだけを使う。乱数は種を固定し、落ちたときに同じ操作を流し直せる
 */
const BOOKINGS = 63;
const LANES = 8;
const DAYS = 20;
/** 控えた所で止まる割合 */
const STOPPED = 0.35;
/** 店の変更がサイトに届いた後、返事が失われる割合 */
const UNANSWERED = 0.2;
/** サイトが作った一覧を、照合が受け取るまでの時間の上限。店の変更が届く時間より長くする */
const LISTING_MS = 500;
const DAY = 24 * 60 * 60_000;
const HALF_HOUR = 30 * 60_000;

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
/** 客がサイトで変える項目 */
type Change = { adults?: number; startMs?: number; memo?: string };
type Booking = {
  id: string;
  startMs: number;
  /** 客がサイトで続けて変える。届く順と、控えた所で止まるかは決めない */
  change: (...changes: Change[]) => Promise<void>;
  /** 客がサイトで変え、その通知の処理が控えた所で必ず止まる */
  changeAndStop: (change: Change) => Promise<void>;
  correct: (changes: { partySize?: number; startMs?: number }) => Promise<void>;
  press: (action: 'cancel' | 'restore') => Promise<void>;
  /** 店の変更がサイトへ届き、返事も戻るまで流す */
  deliver: () => Promise<void>;
  /** 客がサイトで変え、その通知が途中で失われる */
  changeAndLose: (change: Change) => void;
  /** 客がサイトで取り消し、その通知が途中で失われる */
  cancelAndLose: () => void;
  /** 毎時の照合。ほかの予約も一緒に見る */
  check: () => Promise<unknown>;
};

const confirmed = (
  { startMs }: Booking,
  partySize: number,
  memo: string | null = null,
): Shape => ({ status: 'confirmed', partySize, startMs, memo });

/** 最初の予約は 2 名で、要望は無い */
const STORIES: readonly ((booking: Booking) => Promise<Shape>)[] = [
  // サイトは要望だけを変える。店が直した人数は残る
  async (booking) => {
    await Promise.all([
      booking.change(
        { memo: '要望 2' },
        { memo: '要望 3' },
        { memo: '要望 4' },
      ),
      booking
        .correct({ partySize: 3 })
        .then(() => booking.correct({ partySize: 4 })),
    ]);
    return confirmed(booking, 4, '要望 4');
  },
  // 店が直した後に、サイトで変わって元に戻る。その間に、店が日を動かす
  async (booking) => {
    await booking.correct({ partySize: 1 });
    const startMs = booking.startMs + DAY;
    await Promise.all([
      booking.change({ adults: 1 }, { adults: 2 }),
      booking
        .correct({ startMs })
        .then(() => booking.correct({ startMs: booking.startMs }))
        .then(() => booking.correct({ startMs })),
    ]);
    return { ...confirmed(booking, 2), startMs };
  },
  // 止まっていた通知の後に店が直し、次の通知と一緒に処理し直す
  async (booking) => {
    await booking.changeAndStop({ adults: 3 });
    await booking.changeAndStop({ adults: 2 });
    await booking.correct({ partySize: 4 });
    await booking.change({ memo: '要望 4' });
    return confirmed(booking, 4, '要望 4');
  },
  // 店が取り消して戻す間に、サイトで人数が変わる
  async (booking) => {
    await Promise.all([
      booking.press('cancel').then(() => booking.press('restore')),
      booking.change({ adults: 2 }, { adults: 3 }),
    ]);
    return confirmed(booking, 3);
  },
  // 店が直した後に、サイトで変わって元に戻る。その間に、店が取り消して戻す
  async (booking) => {
    await booking.correct({ partySize: 1 });
    await Promise.all([
      booking.press('cancel').then(() => booking.press('restore')),
      booking.change({ adults: 1 }, { adults: 2 }),
    ]);
    return confirmed(booking, 2);
  },
  // 店が取り消した予約は、サイトの変更で生き返らない
  async (booking) => {
    await Promise.all([booking.press('cancel'), booking.change({}, {})]);
    return { ...confirmed(booking, 2), status: 'cancelled' };
  },
  // 人数の修正がサイトへ届いた後、店がもう一度直す。その間に、客は時刻だけを変える
  async (booking) => {
    await booking.correct({ partySize: 4 });
    await booking.deliver();
    const startMs = booking.startMs + HALF_HOUR;
    await Promise.all([
      booking.correct({ partySize: 3 }),
      booking.change({ memo: '要望 2' }, { startMs }),
    ]);
    return { ...confirmed(booking, 3, '要望 2'), startMs };
  },
  // 日の修正がサイトへ届いた後、店がもう一度動かす。その間に、客は人数だけを変える
  async (booking) => {
    await booking.correct({ startMs: booking.startMs + DAY });
    await booking.deliver();
    const startMs = booking.startMs + 2 * DAY;
    await Promise.all([
      booking.correct({ startMs }),
      booking.change({ adults: 3 }),
    ]);
    return { ...confirmed(booking, 3), startMs };
  },
  // 人数の修正がサイトへ届いた後、客が前の人数に戻す。その間に、店が日を動かす
  async (booking) => {
    await booking.correct({ partySize: 4 });
    await booking.deliver();
    const startMs = booking.startMs + DAY;
    await Promise.all([
      booking.correct({ startMs }),
      booking.change({ adults: 2 }),
    ]);
    return { ...confirmed(booking, 2), startMs };
  },
];

/**
 * 通知が失われ、照合だけが見つける。照合が一覧を受け取ってから取り込むまでの間にも、店の変更がサイトへ届く。
 * 失われるのは要望の変更だけにする。日時・人数は、照合が見つける前に届いた店の変更で、サイトからも消える
 */
const LOST_STORIES: typeof STORIES = [
  async (booking) => {
    await booking.correct({ partySize: 4 });
    booking.changeAndLose({ memo: '要望 2' });
    await Promise.all([booking.deliver(), booking.check()]);
    return confirmed(booking, 4, '要望 2');
  },
  async (booking) => {
    const startMs = booking.startMs + DAY;
    await booking.correct({ startMs });
    booking.changeAndLose({ memo: '要望 2' });
    await Promise.all([booking.check(), booking.deliver()]);
    return { ...confirmed(booking, 2, '要望 2'), startMs };
  },
  // 人数の修正がサイトへ届いた後、店がもう一度直す
  async (booking) => {
    await booking.correct({ partySize: 4 });
    await booking.deliver();
    await booking.correct({ partySize: 3 });
    booking.changeAndLose({ memo: '要望 2' });
    await Promise.all([booking.deliver(), booking.check()]);
    return confirmed(booking, 3, '要望 2');
  },
  // 失われた通知の次の通知は届く
  async (booking) => {
    await booking.correct({ partySize: 4 });
    booking.changeAndLose({ memo: '要望 2' });
    await Promise.all([
      booking.deliver(),
      booking.check(),
      booking.change({ memo: '要望 3' }),
    ]);
    return confirmed(booking, 4, '要望 3');
  },
  // 店の人数が届いた後に、客が前の人数へ戻す
  async (booking) => {
    await booking.correct({ partySize: 4 });
    await booking.deliver();
    booking.changeAndLose({ adults: 2 });
    await Promise.all([booking.check(), booking.check()]);
    return confirmed(booking, 2);
  },
  // 店が取り消して戻す。戻したことが届くまで、サイトの一覧では取り消し済みになっている。
  // 失われた変更は、予約ありに戻った後の照合で入る
  async (booking) => {
    booking.changeAndLose({ memo: '要望 2' });
    await booking.press('cancel');
    await booking.deliver();
    await booking.press('restore');
    await Promise.all([booking.check(), booking.deliver()]);
    await booking.check();
    return confirmed(booking, 2, '要望 2');
  },
  // 店が取り消して戻す間に、照合が 2 回重なる
  async (booking) => {
    booking.changeAndLose({ memo: '要望 2' });
    await Promise.all([
      booking
        .press('cancel')
        .then(booking.deliver)
        .then(() => booking.press('restore'))
        .then(booking.deliver),
      booking.check().then(booking.check),
    ]);
    await booking.check();
    return confirmed(booking, 2, '要望 2');
  },
  // 店が戻したことが届いた後に、客が取り消す
  async (booking) => {
    await booking.press('cancel');
    await booking.deliver();
    await booking.press('restore');
    await booking.deliver();
    booking.cancelAndLose();
    await Promise.all([booking.check(), booking.check()]);
    return { ...confirmed(booking, 2), status: 'cancelled' };
  },
];

it.each(
  [20261231, 48271, 7919].flatMap((seed) => [
    { title: '店の操作と通知を同時に流しても', stories: STORIES, seed },
    { title: '通知が失われ、途中で照合しても', stories: LOST_STORIES, seed },
  ]),
)(
  '$title、不一致が無い（種 $seed）',
  async ({ stories, seed }) => {
    const random = randomOf(seed);
    const store = await createTestStore(api, { isDemo: true, tables: 12 });
    await passSecondFactor(api, store.owner);
    const connected = await store.owner.call<ChannelOverview>(
      'post',
      store.path('/channels/site-controller'),
      { adapter: 'practice' },
    );
    const connectionId = connected.data.siteController!.id;
    const timeline = new Timeline();
    const site = new Site(timeline);
    const adapter = api.get(PracticeSiteAdapter);
    jest.spyOn(adapter, 'pushStatus').mockImplementation(async (_, update) => {
      const note = (what: string) =>
        timeline.note(update.externalId, `送信 ${update.version} の${what}`);
      note('開始');
      await site.accept(update);
      const isAnswered = random() >= UNANSWERED;
      note(isAnswered ? '返事' : '返事が失われた');
      if (!isAnswered) throw new Error('no reply');
    });
    let lists = 0;
    jest.spyOn(adapter, 'bookings').mockImplementation(async () => {
      const name = `一覧 ${++lists}`;
      const found = site.list(name);
      await sleep(random() * LISTING_MS);
      timeline.note(null, `${name} の受取`);
      return found;
    });
    const check = async () =>
      api.get(ChannelReconcileService).run(
        await api.db.channel_connections.findUniqueOrThrow({
          where: { id: connectionId },
        }),
      );

    const inbound = api.get(ChannelInboundService);
    const process = inbound.process.bind(inbound) as typeof inbound.process;
    const stopping = new Set<string>();
    /** 通知を控え終えたら呼ぶ */
    const noted = new Map<string, () => void>();
    jest.spyOn(inbound, 'process').mockImplementation(async (id) => {
      const { event_id: eventId, payload } =
        await api.db.inbound_events.findUniqueOrThrow({ where: { id } });
      const { externalId, revision } = payload as unknown as ChannelBooking;
      const from = eventId.startsWith(LISTED) ? '照合' : '通知';
      const note = (what: string) =>
        timeline.note(externalId, `${from} ${revision} の処理 ${what}`);
      noted.get(eventId)?.();
      if (stopping.delete(eventId)) {
        note('止まった');
        throw new Error('stopped');
      }
      const receipt = await process(id);
      note(receipt.reason ?? receipt.result);
      return receipt;
    });

    const open = async (index: number): Promise<Booking> => {
      const externalId = `R-${index}`;
      const startMs = store.at(
        17 + (index % 4),
        0,
        addDays(DATE, Math.floor(random() * DAYS)),
      );
      const note = (what: string) => timeline.note(externalId, what);
      const send = async (wire: Wire, isStopped: boolean) => {
        if (isStopped) stopping.add(wire.message_id);
        note(`通知 ${wire.reservation.version} の到着`);
        await inbound.receive(connectionId, wire).catch((error: Error) => {
          if (error.message !== 'stopped') throw error;
        });
      };
      const change = async (
        changes: readonly Change[],
        isStopped: () => boolean,
      ) => {
        const done: Promise<void>[] = [];
        await site.hold(externalId, async () => {
          const wires = changes.map((item) => site.change(externalId, item));
          await Promise.all(
            shuffled(wires, random).map(async (wire) => {
              await sleep(random() * 40);
              const isNoted = new Promise<void>((resolve) =>
                noted.set(wire.message_id, resolve),
              );
              done.push(send(wire, isStopped()));
              await isNoted;
            }),
          );
        });
        await Promise.all(done);
      };
      await send(site.open(externalId, startMs), false);
      const { id } = await api.db.reservations.findFirstOrThrow({
        where: { store_id: store.storeId, external_id: externalId },
      });
      return {
        id,
        startMs,
        change: (...changes) => change(changes, () => random() < STOPPED),
        changeAndStop: (item) => change([item], () => true),
        correct: async (changes) => {
          await submit(store, {
            type: 'reservation.update',
            id,
            changes,
            override: '電話で聞いた',
          });
          note(`店の修正 ${JSON.stringify(changes)}`);
        },
        press: async (action) => {
          await submit(store, { type: 'reservation.action', id, action });
          note(`店の操作 ${action}`);
        },
        deliver: () => resumeAll(store, id),
        changeAndLose: (item) => void site.change(externalId, item),
        cancelAndLose: () => site.cancel(externalId),
        check,
      };
    };

    const expected = new Map<string, Shape>();
    const indexes = Array.from({ length: BOOKINGS }, (_, index) => index);
    await Promise.all(
      Array.from({ length: LANES }, async () => {
        for (let at = indexes.shift(); at !== undefined; at = indexes.shift()) {
          const booking = await open(at);
          // ほかの予約の処理が動いている間に、止まった通知の続きと店の変更の送信も流す
          const shape = await stories[at % stories.length](booking);
          expected.set(`R-${at}`, shape);
          await resume(store);
        }
      }),
    );
    await resumeAll(store);

    const readLedger = async () => {
      const rows = await api.db.reservations.findMany({
        where: { store_id: store.storeId },
      });
      return new Map(
        rows.map((row) => [
          row.external_id!,
          {
            status: row.status,
            partySize: row.party_size,
            startMs: row.start_at.getTime(),
            memo: row.guest_request,
          },
        ]),
      );
    };
    const mismatchesIn = (found: ReadonlyMap<string, Shape>) =>
      mismatchesOf(found, expected).map((item) => ({
        ...item,
        timeline: timeline.of(item.externalId),
      }));
    expect(mismatchesIn(await readLedger())).toEqual([]);
    // 送っている途中に客が変えると、サイトには店の前の内容が残る。毎時の照合が 1 回で直す
    await check();
    await resumeAll(store);
    const last = await check();
    expect(mismatchesIn(await readLedger())).toEqual([]);
    expect(mismatchesIn(site.shapes())).toEqual([]);
    expect({
      ...last,
      timelines: last?.mismatches.map(({ externalId }) =>
        timeline.of(externalId),
      ),
    }).toMatchObject({
      recovered: 0,
      resent: 0,
      mismatchCount: 0,
      timelines: [],
    });
    // 取り込み待ち・登録できなかったものが残っていない
    expect(
      await api.db.inbound_events.count({
        where: {
          connection_id: connectionId,
          status: { in: ['received', 'failed'] },
        },
      }),
    ).toBe(0);
    // 新しい予約を取り込んでいる途中に照合すると «台帳に無い» と一度出て、次の照合で閉じる
    expect(
      await api.db.inbox_items.count({
        where: {
          store_id: store.storeId,
          kind: 'correction',
          ...(stories === LOST_STORIES && { status: 'open' }),
        },
      }),
    ).toBe(0);
  },
  300_000,
);

function mismatchesOf(
  found: ReadonlyMap<string, Shape>,
  expected: ReadonlyMap<string, Shape>,
) {
  expect(found.size).toBe(BOOKINGS);
  return [...expected].flatMap(([externalId, wanted]) => {
    const shape = found.get(externalId);
    const isSame = JSON.stringify(shape) === JSON.stringify(wanted);
    return isSame ? [] : [{ externalId, shape, wanted }];
  });
}

/** 店の人の操作 1 つ */
async function submit(store: TestStore, command: LedgerCommand) {
  const { id } = command as { id: string };
  const row = await api.db.reservations.findUniqueOrThrow({ where: { id } });
  const startMs =
    command.type === 'reservation.update'
      ? command.changes.startMs
      : row.start_at.getTime();
  const reply = await store.manager.call<{
    results?: { reason: unknown }[];
  }>(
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
/** 止まった通知の続きと店の変更の送信を、予定の時刻を待たずに流す */
async function resume(store: TestStore) {
  // 店の操作が書いている行は飛ばす。待つと、送信を 2 つ積む操作と互いに待ち合うことがある
  await api.db.$executeRaw`
    UPDATE booking.outbox SET next_attempt_at = now() WHERE id IN (
      SELECT id FROM booking.outbox WHERE status = 'pending' AND store_id = ${store.storeId}::uuid
      FOR UPDATE SKIP LOCKED)`;
  await api.get(OutboxDispatcher).drain();
}
/** 残りが無くなるまで流す。`reservationId` を渡すと、その予約の変更がサイトへ届くまで */
async function resumeAll(store: TestStore, reservationId?: string) {
  for (let index = 0; index < 40; index++) {
    await resume(store);
    const count = await api.db.outbox.count({
      where: {
        store_id: store.storeId,
        status: { in: ['pending', 'sending'] },
        ...(reservationId && {
          topic: 'channel.status',
          coalesce_key: reservationId,
        }),
      },
    });
    if (count === 0) return;
    await sleep(20);
  }
  throw new Error('送信が終わらない');
}

/** サイトが持っている予約 1 件 */
type Held = {
  version: number;
  adults: number;
  startMs: number;
  memo: string | null;
  /** 最後に届いた店の変更の版と状態 */
  storeVersion: number;
  status: string;
  isCancelledByGuest?: boolean;
};
const statusOf = ({ status, isCancelledByGuest }: Held) =>
  isCancelledByGuest ? 'cancelled' : status;
/** 起きたことと時刻。処理の時間差で結果が変わるので、種を固定しても同じ失敗は再現しない。落ちた予約の分を出力する */
class Timeline {
  private readonly startMs = performance.now();
  private readonly rows: { externalId: string | null; text: string }[] = [];

  /** 全部の予約に関わることは、`externalId` を null にする */
  note(externalId: string | null, what: string): void {
    const atMs = (performance.now() - this.startMs).toFixed(1);
    this.rows.push({ externalId, text: `${atMs}ms ${what}` });
  }

  of(externalId: string): string[] {
    return this.rows
      .filter((row) => (row.externalId ?? externalId) === externalId)
      .map(({ text }) => text);
  }
}

/** 店の変更を受けて、次の通知に載せて戻すサイト */
class Site {
  private readonly bookings = new Map<string, Held>();
  private readonly turns = new Map<string, Promise<void>>();

  constructor(private readonly timeline: Timeline) {}

  /**
   * 同じ予約の «客の変更と、その通知» と «店の変更の受け取り» を 1 つずつ行う。
   * 通知が届く途中で店の変更が届くと、どちらが先かを通知の内容から決められず、結果が 1 つに決まらない
   */
  async hold(
    externalId: string,
    work: () => void | Promise<void>,
  ): Promise<void> {
    const turn = (this.turns.get(externalId) ?? Promise.resolve()).then(work);
    this.turns.set(
      externalId,
      turn.catch(() => undefined),
    );
    await turn;
  }

  accept(update: SiteStatusUpdate): Promise<void> {
    return this.hold(update.externalId, () => {
      const held = this.bookings.get(update.externalId)!;
      if (update.version < held.storeVersion) return;
      held.storeVersion = update.version;
      held.status = update.status;
      held.adults = update.partySize;
      held.startMs = update.startMs;
      this.note(update.externalId, `送信 ${update.version} の到着`);
    });
  }

  open(externalId: string, startMs: number): Wire {
    this.bookings.set(externalId, {
      version: 0,
      adults: 2,
      startMs,
      memo: null,
      storeVersion: 0,
      status: 'confirmed',
    });
    return this.change(externalId, {});
  }

  /** 客が変えた後の姿の通知 */
  change(externalId: string, changes: Change): Wire {
    const held = this.bookings.get(externalId)!;
    Object.assign(held, changes, { version: held.version + 1 });
    this.note(externalId, `客の変更 ${JSON.stringify(changes)}`);
    return wireOf(externalId, held);
  }

  /** 客が取り消した。店の変更では、予約ありに戻らない */
  cancel(externalId: string): void {
    const held = this.bookings.get(externalId)!;
    held.version += 1;
    held.isCancelledByGuest = true;
    this.note(externalId, '客の取り消し');
  }

  /** サイトの側で起きたことと、その時のサイトの姿 */
  private note(externalId: string, what: string): void {
    const held = this.bookings.get(externalId)!;
    const { version, adults, startMs, memo } = held;
    this.timeline.note(
      externalId,
      `${what} → 版 ${version} ${statusOf(held)} ${adults} 名 ${new Date(startMs).toISOString()} ${memo ?? ''}`,
    );
  }

  shapes(): Map<string, Shape> {
    return new Map(
      [...this.bookings].map(([externalId, held]) => [
        externalId,
        {
          status: statusOf(held),
          partySize: held.adults,
          startMs: held.startMs,
          memo: held.memo,
        },
      ]),
    );
  }

  list(name: string): ChannelBooking[] {
    for (const externalId of this.bookings.keys()) {
      this.note(externalId, `${name} の作成`);
    }
    return [...this.bookings].map(([externalId, held]) => ({
      externalId,
      revision: held.version,
      status: statusOf(held) === 'cancelled' ? 'cancelled' : 'booked',
      media: null,
      startMs: held.startMs,
      partySize: held.adults,
      childCount: 0,
      durationMinutes: null,
      seatTypeCode: null,
      courses: [],
      guest: {
        name: `見本 ${externalId}`,
        phoneE164: null,
        email: null,
        language: 'ja',
      },
      request: held.memo,
    }));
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
type Wire = ReturnType<typeof wireOf>;
const wireOf = (
  externalId: string,
  held: Pick<Held, 'version' | 'adults' | 'startMs' | 'memo'>,
) => ({
  message_id: `${externalId}-${held.version}`,
  reservation: {
    no: externalId,
    version: held.version,
    state: 'OPEN',
    site_name: null,
    visit_at: new Date(held.startMs).toISOString(),
    adults: held.adults,
    children: 0,
    seat_code: null,
    plans: [],
    customer: { name: `見本 ${externalId}`, tel: null, mail: null, lang: 'ja' },
    memo: held.memo,
  },
});
