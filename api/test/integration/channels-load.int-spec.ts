import type {
  ChannelBooking,
  ChannelOverview,
} from '@shared/contracts/channels';
import { addDays } from '@shared/domain/serviceDate';
import { OutboxDispatcher } from '../../src/core/ledger';
import { ChannelInboundService } from '../../src/v1/business/channels/channel-inbound.service';
import { ChannelReconcileService } from '../../src/v1/business/channels/channel-reconcile.service';
import { PracticeSiteAdapter } from '../../src/v1/mock/site-controller/practice-site.adapter';
import { startTestApi, type TestApi } from './support/api';
import {
  createTestStore,
  DATE,
  passSecondFactor,
  type TestStore,
} from './support/store';

/**
 * #2194 通知 1,000 件を、順番ばらばら・重複あり・一部は届かない状態で流し、台帳がサイトと一致することを確かめる。
 * 乱数の種は固定。落ちたときに同じ並びで流し直せる
 */
const NOTICES = 1_000;
const LOST = 40;
const REPEATED = 120;
const LANES = 8;
const DAYS = 25;

let api: TestApi;
let store: TestStore;
beforeAll(async () => {
  api = await startTestApi();
  store = await createTestStore(api, { isDemo: true, tables: 12 });
  await passSecondFactor(api, store.owner);
  await store.owner.call('post', store.path('/channels/site-controller'), {
    adapter: 'practice',
  });
});
afterAll(() => api?.close());

let seed = 20261224;
const random = () => {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
};
const pick = (n: number) => Math.floor(random() * n);
const shuffled = <T>(items: readonly T[]): T[] =>
  items
    .map((item) => ({ item, key: random() }))
    .sort((a, b) => a.key - b.key)
    .map(({ item }) => item);

/** 1 件の予約の一生。変更を重ね、3 割は取り消し、そのまた一部は取り直す */
function lifeOf(index: number): ChannelBooking[] {
  const externalId = `L-${index}`;
  const first: ChannelBooking = {
    externalId,
    revision: 1,
    status: 'booked',
    media: 'お試しサイト A',
    startMs: store.at(17 + pick(4), 30 * pick(2), addDays(DATE, pick(DAYS))),
    partySize: 1 + pick(4),
    childCount: 0,
    durationMinutes: null,
    seatTypeCode: null,
    courses: [],
    guest: {
      name: `見本 ${index}`,
      phoneE164: `+8190${String(10_000_000 + index)}`,
      email: null,
      language: 'ja',
    },
    request: null,
  };
  const all = [first];
  for (let change = pick(5); change > 0; change--) {
    const last = all.at(-1)!;
    all.push({
      ...last,
      revision: last.revision + 1,
      partySize: 1 + pick(4),
      startMs: store.at(17 + pick(4), 30 * pick(2), addDays(DATE, pick(DAYS))),
    });
  }
  if (random() < 0.3) {
    const last = all.at(-1)!;
    all.push({ ...last, revision: last.revision + 1, status: 'cancelled' });
    if (random() < 0.3) {
      all.push({ ...last, revision: last.revision + 2, status: 'booked' });
    }
  }
  return all;
}

type Notice = { id: string; booking: ChannelBooking };
const wireOf = ({ id, booking }: Notice) => ({
  message_id: id,
  reservation: {
    no: booking.externalId,
    version: booking.revision,
    state: booking.status === 'booked' ? 'OPEN' : 'CANCEL',
    site_name: booking.media,
    visit_at: new Date(booking.startMs).toISOString(),
    adults: booking.partySize,
    children: 0,
    seat_code: null,
    plans: [],
    customer: {
      name: booking.guest.name,
      tel: booking.guest.phoneE164,
      mail: null,
      lang: 'ja',
    },
    memo: null,
  },
});
const latest = (bookings: readonly ChannelBooking[]) => {
  const found = new Map<string, ChannelBooking>();
  for (const booking of bookings) {
    const known = found.get(booking.externalId);
    if (!known || known.revision < booking.revision) {
      found.set(booking.externalId, booking);
    }
  }
  return [...found.values()];
};
const shapeOf = (bookings: readonly ChannelBooking[]) =>
  bookings
    .filter(({ status }) => status === 'booked')
    .map(
      ({ externalId, startMs, partySize }) =>
        `${externalId} ${new Date(startMs).toISOString()} ${partySize}`,
    )
    .sort();
const ledgerShape = async () => {
  const rows = await api.db.reservations.findMany({
    where: { store_id: store.storeId, status: 'confirmed' },
    select: { external_id: true, start_at: true, party_size: true },
  });
  return rows
    .map(
      (row) =>
        `${row.external_id} ${row.start_at.toISOString()} ${row.party_size}`,
    )
    .sort();
};

/** 送る時刻を待たずに、残っている裏方の処理を全部流す */
const drain = async () => {
  for (let i = 0; i < 40; i++) {
    await api.db
      .$executeRaw`UPDATE booking.outbox SET next_attempt_at = now() WHERE status = 'pending' AND store_id = ${store.storeId}::uuid`;
    if ((await api.get(OutboxDispatcher).drain()) === 0) break;
  }
};

it('1,000 件を順番ばらばら・重複・欠落ありで流しても、台帳はサイトと一致する', async () => {
  const history: Notice[] = [];
  for (let index = 0; history.length < NOTICES - REPEATED + LOST; index++) {
    for (const booking of lifeOf(index)) {
      history.push({ id: `m-${index}-${booking.revision}`, booking });
    }
  }
  history.length = NOTICES - REPEATED + LOST;
  const mixed = shuffled(history);
  const arrived = mixed.slice(LOST);
  const stream = shuffled([
    ...arrived,
    ...Array.from({ length: REPEATED }, () => arrived[pick(arrived.length)]),
  ]);
  expect(stream).toHaveLength(NOTICES);

  const { data } = await store.owner.call<ChannelOverview>(
    'get',
    store.path('/channels'),
  );
  const connectionId = data.siteController!.id;
  const inbound = api.get(ChannelInboundService);
  const counts = { processed: 0, duplicate: 0, other: 0, interrupted: 0 };
  const queue = [...stream];
  await Promise.all(
    Array.from({ length: LANES }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const receipt = await inbound
          .receive(connectionId, wireOf(next))
          .catch(() => null);
        if (!receipt) {
          // 混み合って途中で切れた 1 通。控えが残っているので、下の再試行が拾う
          counts.interrupted += 1;
          continue;
        }
        const { result, reason } = receipt;
        if (result === 'processed') counts.processed += 1;
        else if (reason === 'duplicate') counts.duplicate += 1;
        else counts.other += 1;
        expect(result).not.toBe('failed');
      }
    }),
  );
  expect(counts.interrupted).toBeLessThan(NOTICES / 20);
  expect(counts.duplicate).toBeLessThanOrEqual(REPEATED + counts.interrupted);
  await drain();
  expect(await ledgerShape()).toEqual(
    shapeOf(latest(arrived.map(({ booking }) => booking))),
  );
  expect(
    await api.db.inbound_events.count({
      where: { connection_id: connectionId, status: 'received' },
    }),
  ).toBe(0);

  // 届かなかった 40 件は、照合が埋める
  const truth = latest(history.map(({ booking }) => booking));
  const bookings = jest
    .spyOn(api.get(PracticeSiteAdapter), 'bookings')
    .mockResolvedValue(truth);
  const row = await api.db.channel_connections.findUniqueOrThrow({
    where: { id: connectionId },
  });
  const check = await api.get(ChannelReconcileService).run(row);
  bookings.mockRestore();
  expect(await ledgerShape()).toEqual(shapeOf(truth));
  expect(check).toMatchObject({
    siteCount: shapeOf(truth).length,
    ledgerCount: shapeOf(truth).length,
    mismatchCount: 0,
  });
  expect(check!.recovered).toBeGreaterThan(0);

  // 1 つの卓に、時間の重なる予約が入っていない
  const [{ clashes }] = await api.db.$queryRaw<{ clashes: number }[]>`
    SELECT count(*)::int AS clashes FROM booking.reservation_tables a
      JOIN booking.reservations ra ON ra.id = a.reservation_id AND ra.status = 'confirmed'
      JOIN booking.reservation_tables b ON b.table_id = a.table_id AND b.reservation_id > a.reservation_id
      JOIN booking.reservations rb ON rb.id = b.reservation_id AND rb.status = 'confirmed'
    WHERE ra.store_id = ${store.storeId}::uuid AND ra.start_at < rb.end_at AND rb.start_at < ra.end_at`;
  expect(clashes).toBe(0);

  // 空席の送信も残らない
  await drain();
  expect(
    await api.db.outbox.count({
      where: {
        store_id: store.storeId,
        topic: { startsWith: 'channel.' },
        status: { in: ['pending', 'sending', 'failed'] },
      },
    }),
  ).toBe(0);
}, 900_000);
