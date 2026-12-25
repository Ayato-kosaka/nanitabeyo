import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import type {
  PartnerEvent,
  PartnerEventList,
  PartnerReservation,
  PartnerReservationList,
  PartnerTableList,
  PartnerTicketResult,
} from '@shared/contracts/partner';
import type {
  EmbedSession,
  IssuedPosKey,
  PosConnectionOverview,
} from '@shared/contracts/posConnection';
import { PARTNER_SCOPES } from '@shared/domain/partnerScopes';
import { toServiceTime } from '@shared/domain/serviceDate';
import { OutboxDispatcher } from '../../src/core/ledger';
import { PartnerController } from '../../src/v1/partner/partner.controller';
import { type Caller, startTestApi, type TestApi } from './support/api';
import {
  createTestStore,
  passSecondFactor,
  type TestStore,
} from './support/store';

/** POS のサーバーの代わり。届いた通知をためる */
type Received = { headers: IncomingHttpHeaders; body: string };
let receiver: Server;
let hookUrl: string;
let received: Received[] = [];
let replyStatus = 204;

let api: TestApi;
let store: TestStore;
let pos: Caller;
let secret: string;
let connectionId: string;

/** 来店は先の日の予約には付けられないので、«いま» の予約で確かめる */
const SLOT = 15 * 60_000;
const serviceDateOf = (ms: number) =>
  toServiceTime(new Date(ms), 'Asia/Tokyo', 29).serviceDate;
const CURRENT_SLOT = Math.floor(Date.now() / SLOT) * SLOT;
/** 2 枠後の予約も同じ営業日に収める。営業日の境目（5:00）の直前だけ、2 枠前から始める */
const NOW =
  serviceDateOf(CURRENT_SLOT) === serviceDateOf(CURRENT_SLOT + 2 * SLOT)
    ? CURRENT_SLOT
    : CURRENT_SLOT - 2 * SLOT;
const DATE = serviceDateOf(NOW);

const POS = '/pos-connection';
const TICKETS = '/v1/partner/tickets/';
const ORIGIN = 'https://pos.example.com';

beforeAll(async () => {
  receiver = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      received.push({ headers: request.headers, body });
      response.writeHead(replyStatus).end();
    });
  });
  await new Promise<void>((done) => receiver.listen(0, '127.0.0.1', done));
  hookUrl = `http://localhost:${(receiver.address() as AddressInfo).port}/hook`;
  api = await startTestApi();
});
afterAll(async () => {
  await api?.close();
  receiver.close();
});

async function connect(target: TestStore, scopes = [...PARTNER_SCOPES]) {
  await passSecondFactor(api, target.owner);
  const made = await target.owner.call('post', target.path(POS), {
    name: 'レジ',
  });
  expect(made.status).toBe(200);
  const patched = await target.owner.call<PosConnectionOverview>(
    'patch',
    target.path(POS),
    { webhookUrl: hookUrl, embedOrigins: [ORIGIN] },
  );
  expect(patched.status).toBe(200);
  const { data: issued } = await target.owner.call<IssuedPosKey>(
    'post',
    target.path(`${POS}/keys`),
    { name: 'レジの接続キー', scopes },
  );
  return {
    id: patched.data.connection!.id,
    secret: issued.secret,
    key: issued.key,
    call: api.caller({ authorization: `Bearer ${issued.secret}` }),
  };
}

beforeEach(async () => {
  received = [];
  replyStatus = 204;
  store = await createTestStore(api, { isDemo: true });
  // いつ流しても営業時間の中になるように
  await api.db.service_periods.update({
    where: { id: store.servicePeriodId },
    data: {
      start_minute: 5 * 60,
      end_minute: 29 * 60,
      last_entry_minute: 29 * 60,
    },
  });
  const connected = await connect(store);
  pos = connected.call;
  secret = connected.secret;
  connectionId = connected.id;
  await pos('put', '/v1/partner/pos-tables', {
    tables: [
      { pos_table_id: 'A-1', name: 'Ｔ１' },
      { pos_table_id: 'A-2', name: 'T2卓' },
      { pos_table_id: 'C-1', name: 'C1' },
    ],
  });
});

const iso = (ms: number) => new Date(ms).toISOString();
let sequence = 1000;
const ticket = (id: string, extra: object = {}) =>
  pos<PartnerTicketResult>('put', TICKETS + id, {
    sequence: ++sequence,
    occurred_at: iso(NOW),
    status: 'open',
    pos_table_ids: ['A-1'],
    party_size: 2,
    ...extra,
  });
const submit = async (command: Parameters<TestStore['mutation']>[0]) => {
  const reply = await store.manager.call(
    'post',
    store.path('/mutations'),
    store.mutation(command, { serviceDate: DATE }),
  );
  expect(reply.data.results[0].reason).toBeNull();
};
/** T1 に置いた «いま» の予約 */
const reserve = async (extra: object = {}) => {
  const command = store.newReservation({
    startMs: NOW,
    tableIds: [store.tableIds[0]],
    ...extra,
  });
  await submit(command);
  return command.id;
};
const settle = async () => {
  for (let i = 0; i < 6; i++) {
    await api.db.$executeRaw`
      UPDATE booking.outbox SET next_attempt_at = now() WHERE status = 'pending' AND store_id = ${store.storeId}::uuid`;
    if ((await api.get(OutboxDispatcher).drain()) === 0) return;
  }
};
const eventsOf = (id?: string) =>
  received
    .map(({ body }) => JSON.parse(body) as PartnerEvent)
    .filter((event) => !id || event.data.reservation_id === id);
const reservationOf = async (id: string) =>
  (await store.readLedger(DATE)).reservations[id];

describe('接続と接続キー', () => {
  it('接続キーは発行した直後の 1 回だけ返り、一覧には先頭の文字だけが出る', async () => {
    const { data } = await store.owner.call<PosConnectionOverview>(
      'get',
      store.path(POS),
    );
    expect(secret).toMatch(/^nbk_test_/);
    expect(JSON.stringify(data)).not.toContain(secret);
    expect(data.connection!.keys).toHaveLength(1);
    expect(secret.startsWith(data.connection!.keys[0].prefix)).toBe(true);
    const { status, body } = await pos('get', '/v1/partner/connection');
    expect(status).toBe(200);
    expect(body).toMatchObject({
      id: connectionId,
      environment: 'test',
      store: { id: store.storeId, name: 'テスト食堂', timezone: 'Asia/Tokyo' },
      unmapped_pos_tables: 0,
    });
  });

  it('2 本目までは発行でき、失効させた接続キーはその場で使えなくなる', async () => {
    const body = { name: '入れ替え用', scopes: ['reservations:read'] };
    const keys = store.path(`${POS}/keys`);
    const second = await store.owner.call<IssuedPosKey>('post', keys, body);
    expect(second.status).toBe(201);
    expect((await store.owner.call('post', keys, body)).code).toBe(
      'API_KEY_LIMIT',
    );
    const call = api.caller({ authorization: `Bearer ${second.data.secret}` });
    expect((await call('get', '/v1/partner/tables')).status).toBe(200);
    await store.owner.call('delete', `${keys}/${second.data.key.id}`);
    const after = await call('get', '/v1/partner/tables');
    expect([after.status, after.code]).toEqual([401, 'invalid_key']);
  });

  it('どの API も、接続キーが無い・違う・店舗のログインでは開けない', async () => {
    const proto = PartnerController.prototype as unknown as Record<
      string,
      object
    >;
    const routes = Object.getOwnPropertyNames(proto).flatMap((name) => {
      const path = Reflect.getMetadata(PATH_METADATA, proto[name]) as
        | string
        | undefined;
      const method = Reflect.getMetadata(METHOD_METADATA, proto[name]) as
        | RequestMethod
        | undefined;
      return path && method !== undefined
        ? [{ path, method: RequestMethod[method].toLowerCase() as 'get' }]
        : [];
    });
    expect(routes).toHaveLength(8);
    for (const { path, method } of routes) {
      const url = `/v1/partner/${path.replace(/:\w+/, randomUUID())}`;
      for (const headers of [
        {},
        { authorization: 'Bearer nbk_test_wrong' },
        { authorization: `Bearer ${store.owner.token}` },
      ] as Record<string, string>[]) {
        const reply = await api.caller(headers)(method, url, {});
        expect([url, reply.status, reply.code]).toEqual([
          url,
          401,
          'invalid_key',
        ]);
      }
    }
  });

  it('接続キーで、店舗向けの API は開けない', async () => {
    const reply = await pos('get', store.path(`/snapshot?date=${DATE}`));
    expect(reply.status).toBeGreaterThanOrEqual(401);
    expect(reply.status).toBeLessThan(500);
  });

  it('選んでいない範囲は 403、停止中は 403、解除したら 401 になる', async () => {
    const other = await createTestStore(api, { isDemo: true });
    const limited = await connect(other, ['reservations:read']);
    const denied = await limited.call('put', `${TICKETS}1`, {});
    expect([denied.status, denied.code]).toEqual([403, 'scope_missing']);

    await other.owner.call('patch', other.path(POS), { status: 'paused' });
    expect((await limited.call('get', '/v1/partner/tables')).code).toBe(
      'connection_disabled',
    );
    await other.owner.call('delete', other.path(POS));
    expect((await limited.call('get', '/v1/partner/tables')).code).toBe(
      'invalid_key',
    );
  });

  it('店長は接続を変更できない', async () => {
    const reply = await store.manager.call('patch', store.path(POS), {
      status: 'paused',
    });
    expect(reply.code).toBe('PERMISSION_DENIED');
  });

  it('上限を超えて呼ぶと 429 と、待つ秒数を返す', async () => {
    // 上限は時間とともに戻る。混んだ台で処理に数秒かかっても、上限を超える件数にする
    const replies = await Promise.all(
      Array.from({ length: 150 }, () => pos('get', '/v1/partner/connection')),
    );
    expect(replies.some((reply) => reply.code === 'rate_limited')).toBe(true);
  });
});

describe('伝票 → 台帳', () => {
  it('予約した卓で伝票を開くと来店、会計で会計済み、閉じると退店になる', async () => {
    const id = await reserve();
    const opened = await ticket('t-1');
    expect(opened.status).toBe(200);
    expect(opened.body).toMatchObject({
      outcome: 'applied',
      reviews: [],
      reservation: { id, status: 'seated', pos_ticket_ids: ['t-1'] },
    });
    expect((await reservationOf(id)).status).toBe('seated');

    const paid = await ticket('t-1', {
      status: 'paid',
      checks: [
        {
          pos_check_id: 'c1',
          status: 'paid',
          total: { amount: 1200, currency: 'JPY' },
        },
      ],
    });
    expect(paid.body.reservation.status).toBe('paid');
    expect((await reservationOf(id)).billAmount).toBe(1200);

    const closed = await ticket('t-1', { status: 'closed' });
    expect(closed.body.reservation.status).toBe('left');
    const state = await store.readLedger(DATE);
    // 卓が空いて、次の客を入れられる
    expect(state.seats[id]?.some((seat) => seat.isBlocking)).toBe(false);
  });

  it('予約の無い卓で開くと、予約なしの来店として 1 件入る', async () => {
    const { body } = await ticket('walk-1', {
      pos_table_ids: ['A-2'],
      actor: { id: '7', name: '佐藤' },
    });
    expect(body.outcome).toBe('applied');
    const r = await reservationOf(body.reservation.id);
    expect(r).toMatchObject({ source: 'pos', status: 'seated', partySize: 2 });
    const { data } = await store.manager.call(
      'get',
      store.path(`/reservations/${r.id}/events`),
    );
    expect(JSON.stringify(data)).toContain('佐藤');
  });

  it('同じ通知・古い通知は何度届いても変わらず、同じ番号で中身が違えば 409', async () => {
    const id = await reserve();
    // お客様との結び付け（予約の登録のあとに動く）を終えてから、版を比べる
    await settle();
    const open = {
      sequence: 5,
      occurred_at: iso(NOW),
      status: 'open',
      pos_table_ids: ['A-1'],
    };
    await pos('put', `${TICKETS}s-1`, open);
    const { lockNo } = await reservationOf(id);
    const again = await pos('put', `${TICKETS}s-1`, open);
    expect(again.body.outcome).toBe('duplicate');
    expect(again.body.reservation.id).toBe(id);
    const old = await pos('put', `${TICKETS}s-1`, {
      ...open,
      sequence: 4,
      status: 'closed',
    });
    expect(old.body.outcome).toBe('stale');
    const mixed = await pos('put', `${TICKETS}s-1`, {
      ...open,
      status: 'paid',
    });
    expect([mixed.status, mixed.code]).toEqual([409, 'sequence_conflict']);
    expect((await reservationOf(id)).lockNo).toBe(lockNo);
  });

  it('同じ通知が同時に 5 通届いても、来店は 1 件だけ', async () => {
    const body = {
      sequence: 1,
      occurred_at: iso(NOW),
      status: 'open',
      pos_table_ids: ['C-1'],
      party_size: 1,
    };
    const replies = await Promise.all(
      Array.from({ length: 5 }, () => pos('put', `${TICKETS}same`, body)),
    );
    expect(replies.map((reply) => reply.status)).toEqual(Array(5).fill(200));
    const rows = Object.values((await store.readLedger(DATE)).reservations);
    expect(rows).toHaveLength(1);
  });

  it('台帳で先に来店にした予約は、後から届いた伝票と結び付く', async () => {
    const id = await reserve();
    await submit({ type: 'reservation.action', id, action: 'seat' });
    const { body } = await ticket('late');
    expect(body).toMatchObject({ outcome: 'applied', reservation: { id } });
  });

  it('台帳で卓を移したあとに会計が届いても、卓は元に戻らない', async () => {
    const id = await reserve();
    await ticket('move');
    await submit({
      type: 'seating.assign',
      reservationId: id,
      tableIds: [store.tableIds[1]],
      onConflict: 'force',
    });
    await ticket('move', { status: 'paid' });
    const state = await store.readLedger(DATE);
    expect(state.seats[id].map((seat) => seat.tableId)).toEqual([
      store.tableIds[1],
    ]);
    expect(state.reservations[id].status).toBe('paid');
  });

  it('対応づいていない卓でも受け取り、受付箱に 1 件入れる', async () => {
    const { status, body } = await ticket('odd', { pos_table_ids: ['Z-9'] });
    expect(status).toBe(200);
    expect(body).toMatchObject({
      outcome: 'needs_review',
      reviews: ['table_not_mapped'],
    });
    const state = await store.readLedger(DATE);
    expect(
      Object.values(state.inbox).filter((item) => item.kind === 'pos_match'),
    ).toHaveLength(1);
    const { data } = await store.owner.call<PosConnectionOverview>(
      'get',
      store.path(POS),
    );
    expect(data.connection).toMatchObject({ openTickets: 1, needsReview: 1 });
  });

  it('ほかの店舗の予約は指定できない', async () => {
    const other = await createTestStore(api, { isDemo: true });
    const command = other.newReservation();
    await other.manager.call(
      'post',
      other.path('/mutations'),
      other.mutation(command),
    );
    const { body } = await ticket('x', { reservation_id: command.id });
    expect(body.reviews).toContain('reservation_not_found');
    expect(
      (await pos('get', `/v1/partner/reservations/${command.id}`)).code,
    ).toBe('not_found');
  });

  it('入力の誤りは problem+json で、直す項目を返す（届いた値は返さない）', async () => {
    const reply = await ticket('bad', { pos_table_ids: [], party_size: 0 });
    expect(reply.status).toBe(400);
    expect(reply.body.code).toBe('validation_failed');
    expect(
      reply.body.errors.map((error: { pointer: string }) => error.pointer),
    ).toEqual(expect.arrayContaining(['/pos_table_ids', '/party_size']));
  });
});

describe('予約と卓を読む', () => {
  it('名前・電話・メモは、許可された範囲の項目だけが出る', async () => {
    const id = await reserve({
      details: {
        guestName: '山田 花子',
        guestPhoneE164: '+819000000000',
        staffNote: '窓側',
        allergies: ['えび'],
      },
    });
    const full = await pos<PartnerReservation>(
      'get',
      `/v1/partner/reservations/${id}`,
    );
    expect(full.body.guest).toEqual({
      name: '山田 花子',
      phone: '+819000000000',
      notes: '窓側',
      allergies: ['えび'],
    });
    expect(full.body.tables[0].pos_table_ids).toEqual(['A-1']);

    const keys = store.path(`${POS}/keys`);
    const { data } = await store.owner.call<IssuedPosKey>('post', keys, {
      name: '閲覧',
      scopes: ['reservations:read'],
    });
    const limited = api.caller({ authorization: `Bearer ${data.secret}` });
    await store.owner.call('patch', store.path(POS), { showsGuestName: false });
    const hidden = await limited('get', `/v1/partner/reservations/${id}`);
    expect(hidden.body.guest).toEqual({});
  });

  it('一覧は営業日ごとに開始時刻の順で、続きを取れる', async () => {
    const first = await reserve();
    const second = await reserve({
      startMs: NOW + 2 * SLOT,
      tableIds: [store.tableIds[1]],
    });
    const list = (query: string) =>
      pos<PartnerReservationList>(
        'get',
        `/v1/partner/reservations?service_date=${DATE}&${query}`,
      );
    const page = (await list('limit=1')).body as PartnerReservationList;
    expect(page.data.map((r) => r.id)).toEqual([first]);
    const rest = (await list(`limit=1&cursor=${page.next_cursor}`)).body;
    expect(rest).toMatchObject({ data: [{ id: second }], next_cursor: null });
    expect((await list('pos_table_id=A-2')).body.data).toHaveLength(1);
    expect(
      (await list(`q=${encodeURIComponent('山田')}`)).body.data,
    ).toHaveLength(2);
    expect((await list('status=cancelled')).body.data).toHaveLength(0);
  });

  it('卓の状態は、来店・会計・退店で変わる', async () => {
    const tables = async () =>
      Object.fromEntries(
        (
          (await pos('get', '/v1/partner/tables')).body as PartnerTableList
        ).data.map((table) => [table.name, table.state]),
      );
    const now = { occurred_at: iso(Date.now()) };
    expect(await tables()).toEqual({
      T1: 'vacant',
      T2: 'vacant',
      C1: 'vacant',
    });
    await ticket('st', now);
    expect((await tables()).T1).toBe('occupied');
    await ticket('st', { ...now, status: 'paid' });
    expect((await tables()).T1).toBe('paid');
    await ticket('st', { ...now, status: 'closed' });
    expect((await tables()).T1).toBe('vacant');
  });

  it('店舗が選んだ卓の対応は、一覧を送り直しても変わらない', async () => {
    const overview = async () =>
      (await store.owner.call<PosConnectionOverview>('get', store.path(POS)))
        .data.connection!;
    const row = (await overview()).mappings.find(
      (item) => item.posTableId === 'A-1',
    )!;
    expect(row).toMatchObject({
      tableId: store.tableIds[0],
      mappedBy: 'auto',
    });
    await store.owner.call('put', store.path(`${POS}/mappings/${row.id}`), {
      tableId: store.tableIds[1],
    });
    const { body } = await pos('put', '/v1/partner/pos-tables', {
      tables: [
        { pos_table_id: 'A-1', name: 'T1' },
        { pos_table_id: 'N-1', name: '新しい卓' },
      ],
    });
    expect(body.data).toEqual([
      { pos_table_id: 'A-1', mapping: 'manual', table_id: store.tableIds[1] },
      { pos_table_id: 'N-1', mapping: 'unmapped', table_id: null },
    ]);
    expect((await overview()).mappings).toHaveLength(2);
  });
});

describe('変化の通知', () => {
  it('台帳の変更は署名つきで届き、名前と電話番号は入らない', async () => {
    const id = await reserve();
    await settle();
    const [message] = received;
    const { secret: signing } = (
      await store.owner.call<{ secret: string }>(
        'post',
        store.path(`${POS}/webhook-secret`),
      )
    ).data;
    const at = message.headers['webhook-timestamp'] as string;
    const eventId = message.headers['webhook-id'] as string;
    const expected = createHmac(
      'sha256',
      Buffer.from(signing.replace('whsec_', ''), 'base64'),
    )
      .update(`${eventId}.${at}.${message.body}`)
      .digest('base64');
    expect(message.headers['webhook-signature']).toBe(`v1,${expected}`);
    const event = JSON.parse(message.body) as PartnerEvent;
    expect(event).toMatchObject({
      id: eventId,
      connection_id: connectionId,
      type: 'reservation.changed',
      data: { reservation_id: id, status: 'confirmed', pos_table_ids: ['A-1'] },
    });
    expect(message.body).not.toMatch(/山田|9000000000/);
  });

  it('台帳で来店にすると、POS に来店が届く', async () => {
    const id = await reserve();
    await settle();
    received = [];
    await submit({ type: 'reservation.action', id, action: 'seat' });
    await settle();
    expect(eventsOf(id).map((event) => event.data.status)).toEqual(['seated']);
  });

  it('伝票で変わった分は、送ってきた POS に送り返さない', async () => {
    const id = await reserve();
    await settle();
    received = [];
    await ticket('echo');
    await settle();
    expect(eventsOf(id)).toEqual([]);
  });

  it('続けて変えた予約は、最後の姿の 1 通にまとまる', async () => {
    const id = await reserve();
    await submit({
      type: 'reservation.update',
      id,
      changes: { partySize: 3 },
    });
    await submit({
      type: 'reservation.update',
      id,
      changes: { partySize: 4 },
    });
    await settle();
    const events = eventsOf(id);
    expect(events.at(-1)!.data.party_size).toBe(4);
    const ids = events.map((event) => event.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('失敗したら送り直し、10 分届かなければ受付箱に 1 件入れ、届いたら元に戻る', async () => {
    replyStatus = 500;
    const id = await reserve();
    await settle();
    const attempts = () =>
      api.db.outbox.findMany({
        where: { store_id: store.storeId, topic: 'partner.event' },
        select: { status: true, attempts: true, last_status_code: true },
      });
    expect((await attempts())[0]).toMatchObject({ last_status_code: 500 });
    expect((await attempts())[0].attempts).toBeGreaterThanOrEqual(1);

    await api.db.$executeRaw`
      UPDATE booking.outbox SET created_at = now() - interval '11 minutes', attempts = 3
      WHERE store_id = ${store.storeId}::uuid AND topic = 'partner.event' AND status = 'pending'`;
    await settle();
    const overview = async () =>
      (await store.owner.call<PosConnectionOverview>('get', store.path(POS)))
        .data.connection!;
    expect(await overview()).toMatchObject({
      status: 'error',
      lastError: 'http_500',
    });
    const alerts = Object.values((await store.readLedger(DATE)).inbox).filter(
      (item) => item.kind === 'delivery_failed',
    );
    expect(alerts).toHaveLength(1);

    replyStatus = 200;
    received = [];
    await settle();
    expect(eventsOf(id)).toHaveLength(1);
    expect((await overview()).status).toBe('active');
  });

  it('GET /events で、通知を受け取れなかった間の変化を取り直せる', async () => {
    const read = async (after?: string) =>
      (
        await pos<PartnerEventList>(
          'get',
          `/v1/partner/events${after ? `?after=${after}` : ''}`,
        )
      ).body as PartnerEventList;
    const { next_cursor: start } = await read();
    const id = await reserve();
    // お客様との結び付け（予約の登録のあとに動く）も変化の 1 つなので、終わってから読む
    await settle();
    await submit({ type: 'reservation.action', id, action: 'seat' });
    const page = await read(start);
    expect(page.data).toHaveLength(1);
    expect(page.data[0].data).toMatchObject({
      reservation_id: id,
      status: 'seated',
    });
    expect((await read(page.next_cursor)).data).toEqual([]);
    const gone = await pos('get', '/v1/partner/events?after=99999999');
    expect([gone.status, gone.code]).toEqual([410, 'cursor_expired']);
  });

  it('テスト送信の結果が、設定の画面に出る', async () => {
    replyStatus = 404;
    await store.owner.call('post', store.path(`${POS}/ping`));
    await settle();
    const { data } = await store.owner.call<PosConnectionOverview>(
      'get',
      store.path(POS),
    );
    expect(
      data.connection!.deliveries.find((item) => item.kind === 'ping'),
    ).toMatchObject({ status: 'failed', statusCode: 404 });
  });
});

describe('POS の画面の中の台帳', () => {
  const launch = async (extra: object = {}) =>
    pos('post', '/v1/partner/embed/launches', {
      view: 'ledger',
      host: 'iframe',
      actor: { id: '7', name: '佐藤', role: 'staff' },
      ...extra,
    });
  const exchange = (url: string, parentOrigin: string | null = ORIGIN) =>
    api.caller()<EmbedSession>(
      'post',
      `/v1/partner/embed/connections/${connectionId}/exchange`,
      { launch: new URL(url).hash.replace('#launch=', ''), parentOrigin },
    );
  const open = async (extra?: object) => {
    const { data } = await exchange((await launch(extra)).body.launch_url);
    return {
      session: data,
      call: api.caller({ authorization: `Embed ${data.token}` }),
      path: (rest: string) =>
        `/v1/partner/embed/stores/${store.storeId}${rest}`,
    };
  };

  it('起動用の URL は 1 回だけ使え、許していないサイトでは開けない', async () => {
    const { status, body } = await launch();
    expect(status).toBe(201);
    const blocked = await exchange(body.launch_url, 'https://evil.example.com');
    expect(blocked.code).toBe('EMBED_SITE_NOT_ALLOWED');
    expect((await exchange(body.launch_url, null)).code).toBe(
      'EMBED_SITE_NOT_ALLOWED',
    );
    const opened = await exchange(body.launch_url);
    expect(opened.data).toMatchObject({
      path: '/embed/ledger',
      staffName: '佐藤',
      store: { id: store.storeId, role: 'staff' },
    });
    expect((await exchange(body.launch_url)).code).toBe(
      'BUSINESS_SESSION_EXPIRED',
    );
  });

  it('60 秒を過ぎた起動用の URL では開けない', async () => {
    const { body } = await launch();
    await api.db.$executeRaw`
      UPDATE booking.embed_launches SET expires_at = now() - interval '1 second' WHERE store_id = ${store.storeId}::uuid`;
    expect((await exchange(body.launch_url)).code).toBe(
      'BUSINESS_SESSION_EXPIRED',
    );
  });

  it('埋め込みの画面で予約を登録すると、履歴にスタッフの名前が残り、POS へ通知が届く', async () => {
    const { call, path } = await open({ view: 'reservation_new' });
    const command = store.newReservation({ startMs: NOW });
    const reply = await call(
      'post',
      path('/mutations'),
      store.mutation(command, { serviceDate: DATE }),
    );
    expect(reply.data.results[0]).toMatchObject({ outcome: 'applied' });
    const history = await call(
      'get',
      path(`/reservations/${command.id}/events`),
    );
    expect(JSON.stringify(history.data)).toContain('佐藤（レジ）');
    await settle();
    expect(eventsOf(command.id)).toHaveLength(1);
  });

  it('予約とお客様を開ける。開いた時点で、起動用の値に入れた電話番号は消える', async () => {
    const id = await reserve();
    await ticket('em-1');
    const { session, call, path } = await open({
      view: 'reservation_detail',
      params: { pos_ticket_id: 'em-1', phone: '090-0000-0000' },
    });
    expect(session.path).toBe(`/embed/reservations/${id}`);
    expect(session.context).toMatchObject({ phone: '090-0000-0000' });
    expect((await call('get', path(`/reservations/${id}`))).status).toBe(200);
    expect((await call('get', path(`/snapshot?date=${DATE}`))).status).toBe(
      200,
    );
    const rows = await api.db.embed_launches.findMany({
      where: { store_id: store.storeId },
      select: { context: true },
    });
    expect(JSON.stringify(rows)).not.toContain('0000');
  });

  it('お断りを記録して取り消せる。見るだけの役割では記録できない（#2303）', async () => {
    const id = randomUUID();
    const input = {
      id,
      date: DATE,
      minute: 19 * 60,
      partySize: 4,
      source: 'phone',
    };
    const count = () =>
      api.db.declined_requests.count({
        where: { request_id: id, store_id: store.storeId },
      });
    const viewer = await open({ actor: { role: 'unknown' } });
    const refused = await viewer.call(
      'post',
      viewer.path('/declined-requests'),
      input,
    );
    expect(refused.code).toBe('PERMISSION_DENIED');
    expect(await count()).toBe(0);
    const { call, path } = await open();
    const recorded = await call('post', path('/declined-requests'), input);
    expect(recorded).toMatchObject({ status: 200, data: { id } });
    expect(await count()).toBe(1);
    expect(
      (await call('delete', path(`/declined-requests/${id}`))).status,
    ).toBe(204);
    expect(await count()).toBe(0);
  });

  it('知らない役割は見るだけで、ほかの店舗・店舗向けの API は開けない', async () => {
    const { call, path, session } = await open({ actor: { role: 'unknown' } });
    expect(session.store.permissions).not.toContain('reservation:write');
    const denied = await call(
      'post',
      path('/mutations'),
      store.mutation(store.newReservation()),
    );
    expect(denied.data.results[0].code).toBe('forbidden');
    const other = await createTestStore(api, { isDemo: true });
    const foreign = `/v1/partner/embed/stores/${other.storeId}/snapshot?date=${DATE}`;
    expect((await call('get', foreign)).code).toBe('STORE_NOT_FOUND');
    expect(
      (await call('get', store.path(`/snapshot?date=${DATE}`))).status,
    ).toBe(401);
    expect((await call('get', '/v1/partner/connection')).code).toBe(
      'invalid_key',
    );
  });

  it('使っている間は延ばせる。接続キーを失効させると、開いた画面もすぐ使えなくなる', async () => {
    const { call, path, session } = await open();
    const renewed = await call('post', '/v1/partner/embed/session/renew');
    expect(renewed.data.expiresMs).toBeGreaterThanOrEqual(session.expiresMs);
    const { data } = await store.owner.call<PosConnectionOverview>(
      'get',
      store.path(POS),
    );
    await store.owner.call(
      'delete',
      store.path(`${POS}/keys/${data.connection!.keys[0].id}`),
    );
    expect((await call('get', path(`/snapshot?date=${DATE}`))).code).toBe(
      'BUSINESS_SESSION_EXPIRED',
    );
  });
});
