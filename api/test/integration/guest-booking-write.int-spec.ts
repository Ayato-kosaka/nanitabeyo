import { randomUUID } from 'node:crypto';
import type {
  GuestCreateResult,
  GuestHold,
  GuestReservation,
  GuestReservationList,
  GuestWait,
} from '@shared/contracts/guestBooking';
import { addDays } from '@shared/domain/serviceDate';
import { LedgerClock } from '../../src/core/ledger';
import { startTestApi, type Caller, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  createTestRestaurant,
  createTestStore,
  DATE,
  type TestStore,
} from './support/store';

let api: TestApi;
let store: TestStore;
let call: Caller;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());

/** 客ごとに別の相手にする（回数の上限を、テストどうしで食い合わないように） */
let visitor = 0;
const newGuest = (headers: Record<string, string> = {}) => {
  visitor += 1;
  return api.caller({
    'x-forwarded-for': `203.0.${100 + (visitor >> 8)}.${visitor & 255}`,
    ...headers,
  });
};
beforeEach(async () => {
  store = await createTestStore(api, { isDemo: true });
  call = newGuest();
});
const at = (suffix: string) =>
  `/v1/restaurants/${store.storeId}/booking${suffix}`;
const settings = (data: object) =>
  api.db.store_settings.update({ where: { store_id: store.storeId }, data });
let phone = 0;
const contact = (extra: object = {}) => ({
  name: '山田 花子',
  phoneE164: `+8190${String(++phone).padStart(8, '0')}`,
  email: `guest${phone}@example.com`,
  ...extra,
});
const party = (extra: object = {}) => ({
  id: randomUUID(),
  startMs: store.at(18),
  partySize: 2,
  ...extra,
});
const create = (extra: object = {}, caller = call) =>
  caller<GuestCreateResult>('post', at('/reservations'), {
    ...party(),
    ...contact(),
    ...extra,
  });
const book = async (extra: object = {}, caller = call) => {
  const reply = await create(extra, caller);
  if (reply.status !== 201) throw new Error(JSON.stringify(reply.body));
  return reply.data;
};
const read = (token: string) =>
  call<GuestReservation>('get', `/v1/booking/${token}`);
const rowOf = (id: string) =>
  api.db.reservations.findUniqueOrThrow({ where: { id } });
/** 店の側から、ある時刻の卓を全部埋める */
const fill = async (hour: number, count = 3) => {
  for (let i = 0; i < count; i++) {
    const reply = await store.staff.call(
      'post',
      store.path('/mutations'),
      store.mutation(
        store.newReservation({
          startMs: store.at(hour),
          details: { guestName: `客${i}` },
        }),
      ),
    );
    expect(reply.data.results[0].code).toBe('ok');
  }
};
const staffDo = async (command: Parameters<TestStore['mutation']>[0]) => {
  const reply = await store.staff.call(
    'post',
    store.path('/mutations'),
    store.mutation(command),
  );
  expect(reply.data.results[0]).toMatchObject({ code: 'ok' });
};

describe('仮押さえから確定まで', () => {
  it('押さえる → 選び直す → 連絡先を入れて確定する', async () => {
    const id = randomUUID();
    const held = await call<GuestHold>('post', at('/holds'), party({ id }));
    expect(held.status).toBe(201);
    const { token, expiresMs } = held.data;
    expect(token).toMatch(/^nbm_/);
    expect(expiresMs - Date.now()).toBeGreaterThan(9 * 60_000);
    expect(expiresMs - Date.now()).toBeLessThanOrEqual(10 * 60_000);
    expect(held.data).toMatchObject({ confirmMode: 'instant', terms: null });

    const changed = await call<GuestHold>(
      'patch',
      `/v1/booking/${token}/hold`,
      {
        startMs: store.at(19),
        partySize: 3,
      },
    );
    expect(changed.data).toMatchObject({
      id,
      startMs: store.at(19),
      endMs: store.at(21),
      partySize: 3,
    });
    expect(changed.data.expiresMs).toBeGreaterThanOrEqual(expiresMs);
    const renewed = await call('patch', `/v1/booking/${token}/hold`, {});
    expect(renewed.status).toBe(200);

    const confirmed = await call<GuestCreateResult>(
      'post',
      `/v1/booking/${token}/confirm`,
      contact({
        allergies: ['えび'],
        request: '窓ぎわ',
        marketingOptIn: true,
      }),
    );
    expect(confirmed.status).toBe(200);
    expect(confirmed.data).toEqual({
      id,
      code: expect.stringMatching(/^[2-9A-Z]{6}$/),
      status: 'confirmed',
      token,
      payment: null,
    });
    expect((await read(token)).data).toMatchObject({
      status: 'confirmed',
      partySize: 3,
      guestName: '山田 花子',
      allergies: ['えび'],
      request: '窓ぎわ',
      isPractice: true,
      canChange: true,
      canCancel: true,
      holdExpiresMs: null,
    });
    expect(await rowOf(id)).toMatchObject({
      source: 'store_page',
      created_by_kind: 'guest',
      created_by_id: null,
    });
    expect(
      await api.db.guest_consents.findMany({
        where: { reservation_id: id },
        select: { kind: true, is_granted: true },
      }),
    ).toEqual([{ kind: 'marketing', is_granted: true }]);
  });

  it('同じ id の送り直しは、同時でもあとからでも 1 件。返事も同じ', async () => {
    const input = { ...party(), ...contact() };
    const replies = await Promise.all(
      Array.from({ length: 4 }, () => create(input)),
    );
    replies.push(await create(input));
    for (const reply of replies) {
      expect(reply.data).toEqual(replies[0].data);
      expect(reply.status).toBe(201);
    }
    const where = { store_id: store.storeId };
    expect(await api.db.reservations.count({ where })).toBe(1);
    const other = await create({ ...input, partySize: 3 });
    expect(other).toMatchObject({
      status: 409,
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
  });

  it('期限が切れたら席が戻り、その鍵では確定できない。続けて別の人が取れる', async () => {
    await fill(18, 2);
    const held = await call<GuestHold>('post', at('/holds'), party());
    expect(held.status).toBe(201);
    const next = newGuest();
    const refused = await create({}, next);
    expect(refused).toMatchObject({ status: 409, code: 'full' });
    await api.db.reservations.update({
      where: { id: held.data.id },
      data: { hold_expires_at: new Date(Date.now() - 1000) },
    });
    // 1 分ごとの片付けを待たずに取れる
    const taken = await create({}, next);
    expect(taken.data.status).toBe('confirmed');
    const late = await call(
      'post',
      `/v1/booking/${held.data.token}/confirm`,
      contact(),
    );
    expect(late).toMatchObject({ status: 409, code: 'HOLD_EXPIRED' });
    expect((await rowOf(held.data.id)).cancel_reason).toBe('hold_expired');
  });

  it('画面を閉じて手放した席は、すぐほかの人が取れる。2 回手放しても同じ', async () => {
    await fill(18, 2);
    const held = await call<GuestHold>('post', at('/holds'), party());
    const path = `/v1/booking/${held.data.token}/hold`;
    expect((await call('delete', path)).data).toEqual({ isReleased: true });
    expect((await call('delete', path)).status).toBe(200);
    expect((await create({}, newGuest())).status).toBe(201);
  });

  it('承認してから受ける店では «店の返事待ち» になる', async () => {
    await settings({ web_confirm_mode: 'request' });
    const { token, status } = await book();
    expect(status).toBe('requested');
    expect((await read(token)).data).toMatchObject({
      status: 'requested',
      canCancel: true,
    });
  });
});

describe('断るとき', () => {
  it('満席には代わりの案が付き、断った数に 1 回だけ入る。別の時刻で決まると結び付く', async () => {
    await fill(18);
    const refused = await create();
    expect(refused).toMatchObject({ status: 409, code: 'full' });
    const { alternatives } = refused.body.details;
    expect(alternatives.times.length).toBeGreaterThan(0);
    await create();
    const where = { store_id: store.storeId };
    const [row, ...others] = await api.db.declined_requests.findMany({ where });
    expect(others).toEqual([]);
    expect(row).toMatchObject({
      start_minute: 18 * 60,
      party_size: 2,
      source: 'store_page',
      reason: 'full',
      recovered_reservation_id: null,
    });
    expect(row.offered).toContainEqual({
      kind: 'time',
      startMs: alternatives.times[0].startMs,
    });
    const booked = await book({ startMs: alternatives.times[0].startMs });
    const after = await api.db.declined_requests.findFirstOrThrow({ where });
    expect(after.recovered_reservation_id).toBe(booked.id);
  });

  it('途中で断った予約は、席を残さない', async () => {
    const question = await api.db.guest_questions.create({
      data: {
        store_id: store.storeId,
        label: '駐車場',
        kind: 'yes_no',
        is_required: true,
      },
    });
    const refused = await create();
    expect(refused).toMatchObject({ status: 422, code: 'ANSWERS_INVALID' });
    expect(refused.body.details.problems).toHaveLength(1);
    const where = { store_id: store.storeId, status: 'hold' };
    expect(await api.db.reservations.count({ where })).toBe(0);
    const ok = await create({ answers: { [question.id]: true } });
    expect(ok.status).toBe(201);
  });

  it('受けていない・人数の外・過去・知らないコースは、理由を分けて断る', async () => {
    expect((await create({ partySize: 30 })).code).toBe('party_out_of_range');
    const past = store.at(18, 0, addDays(DATE, -9));
    expect((await create({ startMs: past })).code).toBe('too_late');
    expect(
      (await create({ courses: [{ courseId: randomUUID(), quantity: 2 }] }))
        .code,
    ).toBe('course_unavailable');
    await settings({ web_enabled: false });
    expect((await create()).code).toBe('web_closed');
  });

  describe('#2267 お知らせが届く連絡先', () => {
    const refusal = { status: 400, code: 'VALIDATION_ERROR' };
    const waiting = (extra: object = {}) => ({
      id: randomUUID(),
      date: DATE,
      fromMinute: 1080,
      toMinute: 1200,
      partySize: 2,
      ...contact(),
      ...extra,
    });
    const appUser = async (isAnonymous: boolean) => {
      const user = createTestUser({ isAnonymous });
      if (!isAnonymous) {
        await api.db.users.create({
          data: {
            id: user.userId,
            username: `u_${user.userId.slice(0, 8)}`,
            preferred_locale: 'ja-JP',
          },
        });
      }
      return api.caller({
        authorization: `Bearer ${user.token}`,
        'x-forwarded-for': `203.0.115.${++phone % 250}`,
      });
    };

    it('ログインしていないお客様は、メールアドレスが無いと受け付けない。電話番号は無くてよい', async () => {
      await settings({ waitlist_enabled: true });
      for (const caller of [call, await appUser(true)]) {
        const refused = await create({ email: null }, caller);
        expect(refused).toMatchObject(refusal);
        expect(refused.body.details ?? refused.body.error?.details).toEqual({
          issues: [{ path: 'email', code: 'custom', message: 'email_required' }],
        });
        expect(
          await caller('post', at('/waitlist'), waiting({ email: null })),
        ).toMatchObject(refusal);
      }
      expect(
        await api.db.reservations.count({ where: { store_id: store.storeId } }),
      ).toBe(0);
      expect((await create({ phoneE164: null })).status).toBe(201);
      const joined = await call<GuestWait>(
        'post',
        at('/waitlist'),
        waiting({ phoneE164: null }),
      );
      expect(joined).toMatchObject({ status: 201, data: { hasEmail: true } });
    });

    it('仮押さえの後にメールアドレスが無いと断られても、席は押さえたまま。加えると確定する', async () => {
      const held = await call<GuestHold>('post', at('/holds'), party());
      const path = `/v1/booking/${held.data.token}/confirm`;
      expect(await call('post', path, contact({ email: null }))).toMatchObject(
        refusal,
      );
      expect((await rowOf(held.data.id)).status).toBe('hold');
      const confirmed = await call<GuestCreateResult>('post', path, contact());
      expect(confirmed.data.status).toBe('confirmed');
      expect((await read(held.data.token)).data.hasEmail).toBe(true);
    });

    it('アプリにログインしている利用者は、電話番号だけでも予約とキャンセル待ちができる', async () => {
      await settings({ waitlist_enabled: true });
      const caller = await appUser(false);
      const booked = await book({ email: null }, caller);
      expect((await read(booked.token)).data.hasEmail).toBe(false);
      const held = await caller<GuestHold>(
        'post',
        at('/holds'),
        party({ startMs: store.at(20) }),
      );
      const confirmed = await caller<GuestCreateResult>(
        'post',
        `/v1/booking/${held.data.token}/confirm`,
        contact({ email: null }),
      );
      expect(confirmed.data.status).toBe('confirmed');
      expect(
        await caller('post', at('/waitlist'), waiting({ email: null })),
      ).toMatchObject({ status: 201, data: { hasEmail: false } });
      // 電話もメールも無い登録は、だれからも受け付けない
      expect(
        await create({ email: null, phoneE164: null }, caller),
      ).toMatchObject(refusal);
    });
  });

  it('お断りしている客の予約は受けない。理由は言わない', async () => {
    const blocked = contact();
    await api.db.guests.create({
      data: {
        organization_id: store.organizationId,
        phone_e164: blocked.phoneE164,
        name: 'お断りの人',
        is_blocked: true,
      },
    });
    const refused = await create(blocked);
    expect(refused).toMatchObject({ status: 409, code: 'unavailable' });
    expect(
      await api.db.reservations.count({ where: { store_id: store.storeId } }),
    ).toBe(0);
  });

  it('1 人で席をまとめて押さえられない（仮押さえ 5 つ・同じ電話の予約 5 件まで）', async () => {
    const big = await createTestStore(api, { isDemo: true, tables: 12 });
    store = big;
    for (let i = 0; i < 5; i++) {
      const held = await call('post', at('/holds'), party());
      expect(held.status).toBe(201);
    }
    const sixth = await call('post', at('/holds'), party());
    expect(sixth).toMatchObject({ status: 409, code: 'GUEST_LIMIT_REACHED' });
    const same = contact();
    for (let i = 0; i < 5; i++) await book(same, newGuest());
    const more = await create(same, newGuest());
    expect(more).toMatchObject({ status: 409, code: 'GUEST_LIMIT_REACHED' });
  });

  it('書き込みは 1 分に 10 回まで', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) {
      const reply = await call('post', at('/holds'), { id: 'x' });
      statuses.push(reply.status);
    }
    expect(statuses.slice(0, 10)).toEqual(Array(10).fill(400));
    expect(statuses[10]).toBe(429);
  });
});

describe('自分の予約', () => {
  it('日時と人数を変える。自分の席は «埋まっている» と数えない', async () => {
    await fill(18, 2);
    const { token, id } = await book();
    const slots = await call(
      'get',
      `/v1/booking/${token}/slots?date=${DATE}&minute=1080`,
    );
    const own = slots.data.slots.find(
      (slot: { minute: number }) => slot.minute === 18 * 60,
    );
    expect(own.isAvailable).toBe(true);
    const moved = await call<GuestReservation>(
      'patch',
      `/v1/booking/${token}`,
      {
        startMs: store.at(20),
        request: '静かな席',
      },
    );
    expect(moved.status).toBe(200);
    expect(moved.data).toMatchObject({
      startMs: store.at(20),
      request: '静かな席',
    });
    const [event] = await api.db.reservation_events.findMany({
      where: { reservation_id: id, kind: 'changed', actor_kind: 'guest' },
      orderBy: { id: 'desc' },
      take: 1,
    });
    expect(event).toBeDefined();
    await fill(18, 1);
    const refused = await call('patch', `/v1/booking/${token}`, {
      startMs: store.at(18),
    });
    expect(refused).toMatchObject({ status: 409, code: 'full' });
    expect(refused.body.details.alternatives.times.length).toBeGreaterThan(0);
    // 断られても、元の予約はそのまま
    expect((await read(token)).data.startMs).toBe(store.at(20));
  });

  it('別の日へ変えても、同じ鍵で開ける', async () => {
    const { token } = await book();
    const next = addDays(DATE, 1);
    const moved = await call<GuestReservation>(
      'patch',
      `/v1/booking/${token}`,
      {
        startMs: store.at(19, 0, next),
      },
    );
    expect(moved.data).toMatchObject({ serviceDate: next });
    const cancelled = await call('post', `/v1/booking/${token}/cancel`, {
      shownFeeMinor: 0,
    });
    expect(cancelled.data).toMatchObject({ status: 'cancelled' });
  });

  it('取り消す。2 回押しても同じで、席はすぐ空く', async () => {
    await fill(18, 2);
    const { token } = await book();
    const preview = await call('get', `/v1/booking/${token}/cancel-preview`);
    expect(preview.data.fee.feeMinor).toBe(0);
    const body = { reason: '体調が悪いため', shownFeeMinor: 0 };
    const cancelled = await call<GuestReservation>(
      'post',
      `/v1/booking/${token}/cancel`,
      body,
    );
    expect(cancelled.data).toMatchObject({
      status: 'cancelled',
      cancelledBy: 'guest',
      canCancel: false,
    });
    expect(
      (await call('post', `/v1/booking/${token}/cancel`, body)).status,
    ).toBe(200);
    expect((await create({}, newGuest())).status).toBe(201);
    const change = await call('patch', `/v1/booking/${token}`, {
      partySize: 3,
    });
    expect(change).toMatchObject({ status: 409, code: 'invalid_transition' });
  });

  it('遅れる連絡と «行きます» は、変更の締切のあとでも受ける', async () => {
    const { token } = await book();
    await settings({ web_change_deadline_minutes: 60 * 24 * 30 });
    expect((await read(token)).data).toMatchObject({
      canChange: false,
      canCancel: false,
    });
    const change = await call('patch', `/v1/booking/${token}`, {
      partySize: 3,
    });
    expect(change.code).toBe('change_deadline_passed');
    const cancel = await call('post', `/v1/booking/${token}/cancel`, {
      shownFeeMinor: 0,
    });
    expect(cancel.code).toBe('change_deadline_passed');
    const late = await call('post', `/v1/booking/${token}/late`, {
      minutes: 15,
    });
    expect(late.data).toMatchObject({ lateMinutes: 15 });
    const path = `/v1/booking/${token}/reconfirm`;
    expect((await call('post', path)).data.isGuestConfirmed).toBe(true);
    expect((await call('post', path)).data.isGuestConfirmed).toBe(true);
  });

  it('来店したあとの操作は断り、店の受信箱を汚さない', async () => {
    const { token, id } = await book();
    // 予約の日はまだ先なので、来店したことにだけする
    await api.db.reservations.update({
      where: { id },
      data: { status: 'seated', seated_at: new Date() },
    });
    const inbox = () =>
      api.db.inbox_items.count({ where: { store_id: store.storeId } });
    const before = await inbox();
    for (const [method, path, body] of [
      ['post', '/cancel', { shownFeeMinor: 0 }],
      ['patch', '', { partySize: 3 }],
      ['post', '/late', { minutes: 5 }],
    ] as const) {
      const reply = await call(method, `/v1/booking/${token}${path}`, body);
      expect(reply).toMatchObject({ status: 409, code: 'invalid_transition' });
    }
    expect(await inbox()).toBe(before);
  });

  it('知らない鍵・待ちの鍵・古い予約は、どれも «見つからない»', async () => {
    const { token, id } = await book();
    for (const path of [
      'nbm_unknownunknownunknown',
      'x',
      token.replace('nbm_', 'nbw_'),
    ]) {
      expect((await call('get', `/v1/booking/${path}`)).code).toBe(
        'RESERVATION_NOT_FOUND',
      );
    }
    const old = new Date(Date.now() - 100 * 86_400_000);
    await api.db.reservations.update({
      where: { id },
      data: { start_at: old, end_at: new Date(old.getTime() + 1) },
    });
    expect((await read(token)).status).toBe(404);
  });

  it('ログインした人は、自分が入れた予約だけを一覧で見られる', async () => {
    const user = createTestUser({ isAnonymous: true });
    const own = newGuest({ authorization: `Bearer ${user.token}` });
    const mine = await book({}, own);
    await book({ startMs: store.at(20) });
    const list = await own<GuestReservationList>('get', '/v1/booking/mine');
    expect(list.data.items).toHaveLength(1);
    expect(list.data.items[0]).toMatchObject({
      id: mine.id,
      token: mine.token,
      isPractice: true,
      status: 'confirmed',
    });
    expect((await call('get', '/v1/booking/mine')).status).toBe(401);
    // 期限の切れた鍵でも、予約はできる
    const expired = createTestUser({ hours: -1 });
    const guest = newGuest({ authorization: `Bearer ${expired.token}` });
    expect((await create({ startMs: store.at(21) }, guest)).status).toBe(201);
  });
});

describe('キャンセル待ち', () => {
  const wait = (extra: object = {}) => ({
    id: randomUUID(),
    date: DATE,
    fromMinute: 17 * 60,
    toMinute: 19 * 60,
    partySize: 2,
    ...contact(),
    ...extra,
  });
  const join = async (extra: object = {}) => {
    const reply = await call<GuestWait>('post', at('/waitlist'), wait(extra));
    if (reply.status !== 201) throw new Error(JSON.stringify(reply.body));
    return reply.data;
  };
  const openWait = (token: string) =>
    call<GuestWait>('get', `/v1/booking/waitlist/${token}`);
  const entryId = async () =>
    (
      await api.db.waitlist.findFirstOrThrow({
        where: { store_id: store.storeId },
      })
    ).id;

  it('登録 → 店が席を押さえて知らせる → 受けると予約になる', async () => {
    const { token, status } = await join();
    expect(status).toBe('waiting');
    const id = await entryId();
    const reservationId = randomUUID();
    await staffDo({
      type: 'waitlist.notify',
      id,
      offer: { reservationId, code: 'ABCDEF', startMs: store.at(18) },
    });
    expect((await openWait(token)).data).toMatchObject({
      status: 'notified',
      offer: {
        startMs: store.at(18),
        minute: 18 * 60,
        expiresMs: expect.any(Number),
      },
    });
    const accept = { id: randomUUID(), startMs: store.at(18) };
    const path = `/v1/booking/waitlist/${token}/accept`;
    const wrong = await call('post', path, {
      ...accept,
      startMs: store.at(19),
    });
    expect(wrong).toMatchObject({ status: 409, code: 'HOLD_EXPIRED' });
    const booked = await call<GuestCreateResult>('post', path, accept);
    expect(booked.data).toMatchObject({
      id: reservationId,
      status: 'confirmed',
    });
    expect((await call('post', path, accept)).data).toEqual(booked.data);
    expect((await read(booked.data.token)).data).toMatchObject({
      status: 'confirmed',
      guestName: '山田 花子',
    });
    expect((await openWait(token)).data).toMatchObject({
      status: 'booked',
      reservationToken: booked.data.token,
    });
  });

  it('時刻を決めずに知らせたときは、希望の幅で空いている時刻が出る', async () => {
    const { token } = await join({ fromMinute: 18 * 60 });
    await fill(17);
    await staffDo({
      type: 'waitlist.notify',
      id: await entryId(),
    });
    const { offer } = (await openWait(token)).data;
    expect(offer).toMatchObject({ startMs: store.at(19) });
    const booked = await call<GuestCreateResult>(
      'post',
      `/v1/booking/waitlist/${token}/accept`,
      { id: randomUUID(), startMs: store.at(19) },
    );
    expect(booked.data.status).toBe('confirmed');
    expect((await read(booked.data.token)).status).toBe(200);
  });

  it('やめる・受け付けていない・多すぎるときの返事', async () => {
    const { token } = await join();
    const left = await call('post', `/v1/booking/waitlist/${token}/leave`);
    expect(left.data.status).toBe('closed');
    const same = contact();
    for (let i = 0; i < 5; i++) await join(same);
    const more = await call('post', at('/waitlist'), wait(same));
    expect(more).toMatchObject({ code: 'GUEST_LIMIT_REACHED' });
    await staffDo({ type: 'waitlist.reception', isOn: false });
    const closed = await newGuest()('post', at('/waitlist'), wait());
    expect(closed).toMatchObject({ status: 409, code: 'web_closed' });
  });
});

describe('時刻が来たら', () => {
  it('仮押さえ・返事の期限・知らせの期限を片付け、2 回目は何もしない', async () => {
    const clock = api.get(LedgerClock);
    const held = await call<GuestHold>('post', at('/holds'), party());
    const later = Date.now() + 11 * 60_000;
    await clock.runAll(Date.now());
    expect((await rowOf(held.data.id)).status).toBe('hold');
    expect((await clock.runAll(later)).applied).toBeGreaterThan(0);
    expect((await clock.runAll(later)).applied).toBe(0);
    expect(await rowOf(held.data.id)).toMatchObject({
      status: 'cancelled',
      cancelled_by: 'system',
    });
  });

  it('開店の前になると、店の決まりどおりに締める', async () => {
    const clock = api.get(LedgerClock);
    const dayOf = () =>
      api.db.service_days.findFirst({
        where: { store_id: store.storeId, service_date: new Date(DATE) },
      });
    await clock.runAll(store.at(14, 59));
    expect((await dayOf())?.state ?? 'open').toBe('open');
    await clock.runAll(store.at(15));
    expect(await dayOf()).toMatchObject({ state: 'frozen' });
  });
});
