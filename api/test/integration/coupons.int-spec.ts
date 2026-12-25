import { randomUUID } from 'node:crypto';
import type {
  CouponList,
  CouponRestaurants,
  CouponUses,
  CouponView,
  CreateCouponInput,
  PublicCouponList,
  ReservationCoupon,
} from '@shared/contracts/coupons';
import type {
  GuestCreateResult,
  GuestHold,
} from '@shared/contracts/guestBooking';
import type { ReservationAction } from '@shared/domain/reservationStatus';
import { addDays } from '@shared/domain/serviceDate';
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
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
beforeEach(async () => {
  store = await createTestStore(api, { isDemo: true });
});

let visitor = 0;
const newGuest = (headers: Record<string, string> = {}) => {
  visitor += 1;
  return api.caller({
    'x-forwarded-for': `198.51.${100 + (visitor >> 8)}.${visitor & 255}`,
    ...headers,
  });
};
let phone = 0;
const newPhone = () => `+8180${String(++phone).padStart(8, '0')}`;

const TODAY = addDays(DATE, -7);
const input = (extra: Partial<CreateCouponInput> = {}): CreateCouponInput => ({
  id: randomUUID(),
  title: '最初の一杯',
  benefitKind: 'item',
  benefitMinor: 500,
  percentBp: null,
  minSpendMinor: 2500,
  perPartyLimit: 1,
  audience: 'all',
  reuseDays: 0,
  validFrom: TODAY,
  validUntil: addDays(DATE, 7),
  ...extra,
});
const createCoupon = async (extra: Partial<CreateCouponInput> = {}) => {
  const reply = await store.manager.call<CouponView>(
    'post',
    store.path('/coupons'),
    input(extra),
  );
  if (reply.status !== 201) throw new Error(JSON.stringify(reply.body));
  return reply.data;
};
const list = async (call: Caller = store.staff.call) =>
  (await call<CouponList>('get', store.path('/coupons'))).data;
const book = (couponId: string | null, extra: object = {}, call = newGuest()) =>
  call<GuestCreateResult>(
    'post',
    `/v1/restaurants/${store.storeId}/booking/reservations`,
    {
      id: randomUUID(),
      startMs: store.at(18),
      partySize: 2,
      name: '山田 花子',
      phoneE164: newPhone(),
      couponId,
      ...extra,
    },
  );
const useOf = async (reservationId: string, call = store.staff.call) =>
  (
    await call<ReservationCoupon>(
      'get',
      store.path(`/reservations/${reservationId}/coupon`),
    )
  ).data.coupon;
/** 来店の日にする。先の日の予約は «来店» にできない */
const arrive = async (id: string) => {
  await api.db.$executeRaw`
    UPDATE booking.reservations SET service_date = service_date - 7,
      start_at = start_at - interval '7 days', end_at = end_at - interval '7 days' WHERE id = ${id}::uuid`;
  await api.db.$executeRaw`
    UPDATE booking.reservation_tables SET start_at = start_at - interval '7 days', end_at = end_at - interval '7 days'
    WHERE reservation_id = ${id}::uuid`;
};
const act = async (
  id: string,
  action: ReservationAction,
  billAmount?: number,
) => {
  if (action === 'seat') await arrive(id);
  const { service_date } = await api.db.reservations.findUniqueOrThrow({
    where: { id },
  });
  const reply = await store.staff.call(
    'post',
    store.path('/mutations'),
    store.mutation(
      { type: 'reservation.action', id, action, billAmount },
      { serviceDate: service_date.toISOString().slice(0, 10) },
    ),
  );
  expect(reply.data.results[0]).toMatchObject({ code: 'ok' });
};

describe('作る・直す・止める', () => {
  it('店長が作ると一覧に出る。送り直しても 1 枚だけで、履歴も 1 行', async () => {
    const body = input();
    const post = () =>
      store.manager.call<CouponView>('post', store.path('/coupons'), body);
    const [first, second] = [await post(), await post()];
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.data).toEqual(first.data);
    expect(await list()).toMatchObject({
      coupons: [
        {
          id: body.id,
          state: 'active',
          usedCount: 0,
          reservedCount: 0,
          isLocked: false,
        },
      ],
      isShownToGuests: true,
      isWebOpen: true,
    });
    const logs = await api.db.audit_logs.findMany({
      where: { store_id: store.storeId, target_type: 'coupon' },
    });
    expect(logs.map((log) => log.action)).toEqual(['coupon.created']);
  });

  it('景品の上限を超えるものは、理由を付けて断る', async () => {
    const reply = await store.manager.call(
      'post',
      store.path('/coupons'),
      input({ minSpendMinor: 2499 }),
    );
    expect(reply).toMatchObject({
      status: 422,
      code: 'COUPON_INVALID',
      body: { details: { problems: ['over_premium_limit'] } },
    });
    expect((await list()).coupons).toEqual([]);
  });

  it('スタッフは見られるが作れない。閲覧だけの人も同じ。ほかの店舗のものは無いのと同じ', async () => {
    const coupon = await createCoupon();
    for (const person of [store.staff, store.viewer]) {
      const reply = await person.call('post', store.path('/coupons'), input());
      expect(reply.status).toBe(403);
      expect((await list(person.call)).coupons).toHaveLength(1);
    }
    const other = await createTestStore(api);
    const stop = await other.manager.call(
      'put',
      other.path(`/coupons/${coupon.id}/active`),
      { isActive: false },
    );
    expect(stop.status).toBe(404);
  });

  it('直せる。ほかの人が先に直していたら断る', async () => {
    const { id, lockNo } = await createCoupon();
    const { id: _id, ...fields } = input({ title: '食後の甘味' });
    const put = (body: object) =>
      store.manager.call<CouponView>('put', store.path(`/coupons/${id}`), body);
    expect((await put({ ...fields, lockNo })).data.title).toBe('食後の甘味');
    expect(await put({ ...fields, lockNo })).toMatchObject({
      status: 409,
      code: 'EDITED_BY_OTHERS',
    });
  });

  it('予約に付いたあとは、終了日を延ばすことだけができる', async () => {
    const { id } = await createCoupon();
    expect((await book(id)).status).toBe(201);
    const { id: _id, ...fields } = input();
    const put = async (extra: object) => {
      const [{ lockNo }] = (await list()).coupons;
      return store.manager.call<CouponView>(
        'put',
        store.path(`/coupons/${id}`),
        { ...fields, ...extra, lockNo },
      );
    };
    for (const extra of [
      { title: '別の品' },
      { minSpendMinor: 5000 },
      { reuseDays: 30 },
      { validUntil: DATE },
    ]) {
      expect(await put(extra)).toMatchObject({
        status: 409,
        code: 'COUPON_IN_USE',
      });
    }
    const later = await put({ validUntil: addDays(DATE, 30) });
    expect(later.data).toMatchObject({
      isLocked: true,
      reservedCount: 1,
      validUntil: addDays(DATE, 30),
    });
  });

  it('止めると客には出ない。もう付いている予約はそのまま使える', async () => {
    const { id } = await createCoupon({ minSpendMinor: 0, benefitMinor: 200 });
    const booked = await book(id);
    const setActive = (isActive: boolean) =>
      store.manager.call<CouponView>(
        'put',
        store.path(`/coupons/${id}/active`),
        { isActive },
      );
    expect((await setActive(false)).data.state).toBe('stopped');
    expect(await book(id)).toMatchObject({
      status: 409,
      code: 'COUPON_NOT_USABLE',
      body: { details: { reason: 'inactive' } },
    });
    await act(booked.data.id, 'seat');
    await act(booked.data.id, 'leave');
    expect(await useOf(booked.data.id)).toMatchObject({ state: 'used' });
    expect((await setActive(true)).data.state).toBe('active');
  });
});

describe('客に見せる', () => {
  const shown = async () =>
    (
      await newGuest()<PublicCouponList>(
        'get',
        `/v1/restaurants/${store.storeId}/coupons`,
      )
    ).data.items;

  it('終わったものと止めたものは出ない。始まる前のものは出る', async () => {
    const live = await createCoupon();
    const soon = await createCoupon({ validFrom: DATE });
    await createCoupon({
      validFrom: addDays(TODAY, -9),
      validUntil: addDays(TODAY, -2),
    });
    const { id } = await createCoupon();
    await store.manager.call('put', store.path(`/coupons/${id}/active`), {
      isActive: false,
    });
    expect((await shown()).map((coupon) => coupon.id)).toEqual([
      live.id,
      soon.id,
    ]);
    // 店舗の中の数は出さない
    expect(Object.keys((await shown())[0])).not.toEqual(
      expect.arrayContaining(['usedCount']),
    );
  });

  it('ネット予約を止めている店・無い店では空', async () => {
    await createCoupon();
    await api.db.store_settings.update({
      where: { store_id: store.storeId },
      data: { web_paused_until: new Date(Date.now() + 3600_000) },
    });
    expect(await shown()).toEqual([]);
    const reply = await newGuest()(
      'get',
      `/v1/restaurants/${randomUUID()}/coupons`,
    );
    expect(reply).toMatchObject({ status: 200, data: { items: [] } });
  });

  it('店の一覧に «クーポン» を出す店だけを、特典の内容つきで返す。確認の済んでいない店は出ない', async () => {
    const restaurantId = await createTestRestaurant(api, 'クーポンの店');
    const { id } = await createCoupon({
      benefitKind: 'percent_off',
      benefitMinor: null,
      percentBp: 1000,
      minSpendMinor: 0,
      audience: 'first_visit',
      validUntil: addDays(DATE, 9),
    });
    const ask = async () =>
      (
        await newGuest()<CouponRestaurants>(
          'get',
          `/v1/coupons/restaurants?ids=${restaurantId},${randomUUID()}`,
        )
      ).data.items;
    await api.db.stores.update({
      where: { id: store.storeId },
      data: { restaurant_id: restaurantId, is_demo: false },
    });
    expect(await ask()).toEqual([]);
    await api.db.stores.update({
      where: { id: store.storeId },
      data: { verification_status: 'verified', verified_at: new Date() },
    });
    const percent = {
      restaurantId,
      id,
      title: '最初の一杯',
      benefitKind: 'percent_off',
      benefitMinor: null,
      percentBp: 1000,
      currency: 'JPY',
      minSpendMinor: 0,
      audience: 'first_visit',
    };
    expect(await ask()).toEqual([percent]);
    // 1 店舗につき、終了日が最も早い 1 件。金額は数値で返す
    const sooner = await createCoupon({
      benefitKind: 'amount_off',
      benefitMinor: 500,
      percentBp: null,
      minSpendMinor: 3000,
      audience: 'all',
      validUntil: addDays(DATE, 1),
    });
    expect(await ask()).toEqual([
      {
        ...percent,
        id: sooner.id,
        benefitKind: 'amount_off',
        benefitMinor: 500,
        percentBp: null,
        minSpendMinor: 3000,
        audience: 'all',
      },
    ]);
    const broken = await newGuest()('get', '/v1/coupons/restaurants?ids=1');
    expect(broken.status).toBe(400);
  });
});

describe('予約で使う', () => {
  it('予約に付き、来店と会計に付いて行く。押し間違いを戻せば元に戻る', async () => {
    const { id: couponId } = await createCoupon();
    const { data } = await book(couponId);
    expect(await useOf(data.id)).toMatchObject({
      state: 'reserved',
      reason: null,
    });
    const mine = await newGuest()<ReservationCoupon>(
      'get',
      `/v1/booking/${data.token}/coupon`,
    );
    expect(mine.data.coupon).toMatchObject({ id: couponId, state: 'reserved' });

    await act(data.id, 'seat');
    expect(await useOf(data.id)).toMatchObject({ state: 'reserved' });
    await act(data.id, 'pay', 2499);
    expect(await useOf(data.id)).toMatchObject({
      state: 'not_used',
      reason: 'below_min_spend',
    });
    await act(data.id, 'undo_pay');
    expect(await useOf(data.id)).toMatchObject({ state: 'reserved' });
    await act(data.id, 'pay', 2500);
    expect(await useOf(data.id)).toMatchObject({ state: 'used', reason: null });
    expect((await list()).coupons[0]).toMatchObject({
      usedCount: 1,
      reservedCount: 0,
    });
  });

  it('無断キャンセルと取り消しでは使ったことにならず、また使える', async () => {
    const { id: couponId } = await createCoupon({ reuseDays: 90 });
    const phoneE164 = newPhone();
    const first = await book(couponId, { phoneE164 });
    expect(
      await book(couponId, { phoneE164, startMs: store.at(20) }),
    ).toMatchObject({
      status: 409,
      body: { details: { reason: 'used_recently' } },
    });
    await act(first.data.id, 'cancel');
    expect(await useOf(first.data.id)).toMatchObject({ state: 'released' });
    const again = await book(couponId, { phoneE164, startMs: store.at(20) });
    expect(again.status).toBe(201);
    // 断られた予約は残っていない
    const count = await api.db.reservations.count({
      where: { store_id: store.storeId, status: { in: ['hold', 'confirmed'] } },
    });
    expect(count).toBe(1);
  });

  it('会計の額が分からなければ、店舗が使ったかどうかを決める。決めたあとは会計の額で覆らない', async () => {
    const { id: couponId } = await createCoupon();
    const { data } = await book(couponId);
    await act(data.id, 'seat');
    await act(data.id, 'pay');
    const uses = await store.staff.call<CouponUses>(
      'get',
      store.path('/coupon-uses?state=check'),
    );
    expect(uses.data).toMatchObject({
      checkCount: 1,
      items: [
        { reservationId: data.id, state: 'check', guestName: '山田 花子' },
      ],
      nextCursor: null,
    });
    const check = (isUsed: boolean, call = store.staff.call) =>
      call('post', store.path(`/coupon-uses/${uses.data.items[0].id}/check`), {
        isUsed,
      });
    expect((await check(true, store.viewer.call)).status).toBe(403);
    expect((await check(false)).status).toBe(204);
    expect(await useOf(data.id)).toMatchObject({ state: 'not_used' });
    // 押し間違えたら、もう一度決め直せる
    expect((await check(true)).status).toBe(204);
    await act(data.id, 'leave', 100);
    expect(await useOf(data.id)).toMatchObject({ state: 'used' });
    // 会計の額で決まったものは、手では変えられない
    const other = await book(couponId);
    await act(other.data.id, 'seat');
    await act(other.data.id, 'pay', 9000);
    const use = await useOf(other.data.id);
    const late = await store.staff.call(
      'post',
      store.path(`/coupon-uses/${use!.useId}/check`),
      { isUsed: false },
    );
    expect(late.status).toBe(409);
  });

  it('使えない条件: 期間の外・店の関係者・初めての来店だけ・ほかの店のクーポン', async () => {
    const reasonOf = async (
      couponId: string,
      extra: object = {},
      call?: Caller,
    ) => (await book(couponId, extra, call)).body?.details?.reason;
    const ended = await createCoupon({ validUntil: addDays(DATE, -1) });
    expect(await reasonOf(ended.id)).toBe('expired');
    const { id } = await createCoupon();
    const owner = newGuest({ authorization: `Bearer ${store.owner.token}` });
    expect(await reasonOf(id, {}, owner)).toBe('own_store');

    const first = await createCoupon({ audience: 'first_visit' });
    const phoneE164 = newPhone();
    await api.db.guests.create({
      data: {
        organization_id: store.organizationId,
        name: '前の台帳の人',
        phone_e164: phoneE164,
        imported_visit_count: 3,
      },
    });
    expect(await reasonOf(first.id, { phoneE164 })).toBe('first_visit_only');
    expect((await book(first.id)).status).toBe(201);

    store = await createTestStore(api, { isDemo: true });
    expect(await reasonOf(id)).toBe('inactive');
  });

  it('同じ人が 2 つの画面から同時に予約しても、付くのは 1 件だけ', async () => {
    const { id } = await createCoupon({ reuseDays: 1 });
    const user = createTestUser({ isAnonymous: true });
    const headers = { authorization: `Bearer ${user.token}` };
    const replies = await Promise.all(
      [18, 20].map((hour) =>
        book(id, { startMs: store.at(hour) }, newGuest(headers)),
      ),
    );
    expect(replies.map((reply) => reply.status).sort()).toEqual([201, 409]);
  });

  it('使えないと断られたら、席を持ったままクーポンを外して確定できる', async () => {
    const { id } = await createCoupon({ validUntil: addDays(DATE, -1) });
    const call = newGuest();
    const base = `/v1/restaurants/${store.storeId}/booking`;
    const held = await call<GuestHold>('post', `${base}/holds`, {
      id: randomUUID(),
      startMs: store.at(18),
      partySize: 2,
    });
    const confirm = (couponId: string | null) =>
      call<GuestCreateResult>(
        'post',
        `/v1/booking/${held.data.token}/confirm`,
        {
          name: '山田 花子',
          phoneE164: newPhone(),
          couponId,
        },
      );
    expect(await confirm(id)).toMatchObject({
      status: 409,
      code: 'COUPON_NOT_USABLE',
    });
    expect((await confirm(null)).data.status).toBe('confirmed');
    expect(await useOf(held.data.id)).toBeNull();
  });

  it('来店日を期間の外へ動かすと外れ、戻すと付く', async () => {
    const { id } = await createCoupon({ validUntil: DATE });
    const { data } = await book(id);
    const moveTo = async (to: string) => {
      const reply = await store.staff.call(
        'post',
        store.path('/mutations'),
        store.mutation(
          {
            type: 'reservation.update',
            id: data.id,
            changes: { startMs: store.at(18, 0, to) },
          },
          { serviceDate: to },
        ),
      );
      expect(reply.data.results[0]).toMatchObject({ code: 'ok' });
    };
    const next = addDays(DATE, 1);
    await moveTo(next);
    expect(await useOf(data.id)).toMatchObject({
      state: 'released',
      reason: 'out_of_period',
    });
    await moveTo(DATE);
    expect(await useOf(data.id)).toMatchObject({ state: 'reserved' });
  });
});
