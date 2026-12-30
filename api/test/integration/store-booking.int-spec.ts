import { randomUUID } from 'node:crypto';
import type {
  AttendanceOutlook,
  DeclinedEntries,
  DeclinedRecord,
  DeclinedSummary,
  HandoverNote,
  HandoverNotes,
  MovePlan,
  ReservationDetail,
  ReservationHistory,
  ReservationList,
  StoreAvailability,
} from '@shared/contracts/booking';
import type { MutationsResult } from '@shared/contracts/ledger';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import { addDays } from '@shared/domain/serviceDate';
import { OutboxDispatcher } from '../../src/core/ledger';
import { startTestApi, type Caller, type TestApi } from './support/api';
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
  store = await createTestStore(api);
});

async function send(command: LedgerCommand, serviceDate = DATE) {
  const reply = await store.staff.call<MutationsResult>(
    'post',
    store.path('/mutations'),
    store.mutation(command, { serviceDate }),
  );
  expect(reply.data.results[0]).toMatchObject({
    outcome: 'applied',
    reason: null,
  });
  return reply.data.results[0];
}
type Extra = Parameters<TestStore['newReservation']>[0];
/** 顧客への結び付けなど、書いたあとに続く処理が終わるまで待つ */
const settle = () => api.get(OutboxDispatcher).drain();
async function book(extra: Extra = {}, serviceDate = DATE) {
  const command = store.newReservation(extra);
  await send(command, serviceDate);
  return command.id;
}
const get = <T>(suffix: string, call: Caller = store.staff.call) =>
  call<T>('get', store.path(suffix));
const list = async (query: string, call?: Caller) =>
  (await get<ReservationList>(`/reservations?${query}`, call)).data;
const NEXT = addDays(DATE, 1);
const WEEK = `from=${addDays(DATE, -3)}&to=${addDays(DATE, 3)}`;

describe('予約の一覧', () => {
  it('日をまたいで早い順に返し、続きは重なりも抜けもない', async () => {
    const ids = [
      await book({ startMs: store.at(17, 0) }),
      await book({ startMs: store.at(18, 0) }),
      await book({ startMs: store.at(18, 0) }),
      await book({ startMs: store.at(17, 0, NEXT) }, NEXT),
    ];
    const seen: string[] = [];
    let cursor: string | null = '';
    while (cursor !== null) {
      const page: ReservationList = await list(
        `${WEEK}&limit=2${cursor && `&cursor=${cursor}`}`,
      );
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
    }
    expect(seen).toHaveLength(4);
    expect(new Set(seen)).toEqual(new Set(ids));
    expect([seen[0], seen[3]]).toEqual([ids[0], ids[3]]);

    const reversed = await list(`${WEEK}&order=start_desc`);
    expect(reversed.items[0].id).toBe(ids[3]);
    expect(reversed.items[0].tables[0].name).toMatch(/^[TC]\d$/);
  });

  it('名前（かな・全角の違いは無視）・電話の下 4 桁・予約番号で見つかる', async () => {
    const id = await book({
      details: { guestName: 'サトウ　次郎', guestPhoneE164: '+819011112222' },
    });
    await book();
    const { code } = await api.db.reservations.findUniqueOrThrow({
      where: { id },
      select: { code: true },
    });
    for (const q of ['さとう次郎', '2222', '09011112222', code]) {
      const { items } = await list(`${WEEK}&q=${encodeURIComponent(q)}`);
      expect(items.map((item) => item.id)).toEqual([id]);
    }
    // 権限の無い人は連絡先が見えず、長い番号で当てることもできない
    const { items } = await list(`${WEEK}&q=2222`, store.viewer.call);
    expect(items[0]).toMatchObject({ id, guestPhoneE164: null, allergies: [] });
  });

  it('状態・卓が未定で絞れる。1 年より長い範囲は断る', async () => {
    const placed = await book();
    const waiting = await book();
    await send({ type: 'seating.unassign', reservationId: waiting });
    const unassigned = await list(`${WEEK}&unassigned=true`);
    expect(unassigned.items.map((item) => item.id)).toEqual([waiting]);
    await send({ type: 'reservation.action', id: placed, action: 'cancel' });
    const cancelled = await list(`${WEEK}&status=cancelled,no_show`);
    expect(cancelled.items.map((item) => item.id)).toEqual([placed]);
    const far = await get(`/reservations?from=2026-01-01&to=2028-01-01`);
    expect([far.status, far.code]).toEqual([400, 'VALIDATION_ERROR']);
  });

  it('ほかの店の予約は、一覧にも詳細にも履歴にも出ない', async () => {
    const id = await book();
    const other = await createTestStore(api);
    const call = other.owner.call;
    const theirs = await call<ReservationList>(
      'get',
      other.path(`/reservations?${WEEK}`),
    );
    expect(theirs.data.items).toEqual([]);
    for (const suffix of [
      `/reservations/${id}`,
      `/reservations/${id}/events`,
    ]) {
      const reply = await call('get', other.path(suffix));
      expect([reply.status, reply.code]).toEqual([
        404,
        'RESERVATION_NOT_FOUND',
      ]);
    }
  });
});

describe('予約の詳細と履歴', () => {
  it('卓・コース・客の来店の様子まで 1 回で返す。伏せる人には伏せる', async () => {
    const staff = await api.db.staff.findFirstOrThrow({
      where: { store_id: store.storeId, name: 'ホール' },
    });
    const id = await book({
      details: {
        guestName: '鈴木',
        guestPhoneE164: '+819033334444',
        allergies: ['egg'],
        takenByStaffId: staff.id,
      },
    });
    await settle();
    const { data } = await get<ReservationDetail>(`/reservations/${id}`);
    expect(data).toMatchObject({
      reservation: { id, guestName: '鈴木', allergies: ['egg'] },
      seats: [{ tableId: data.tables[0].id }],
      guest: { name: '鈴木', visitCount: 0 },
      takenByName: 'ホール',
    });
    expect(data.seq).toBeGreaterThan(0);
    const hidden = await get<ReservationDetail>(
      `/reservations/${id}`,
      store.viewer.call,
    );
    expect(hidden.data.reservation).toMatchObject({
      guestPhoneE164: null,
      allergies: [],
    });
  });

  it('履歴は新しい順。前後の値は、見てよい人にだけ見せる', async () => {
    const id = await book();
    await send({
      type: 'reservation.update',
      id,
      changes: { staffNote: '窓ぎわを希望' },
    });
    const { data } = await get<ReservationHistory>(
      `/reservations/${id}/events`,
    );
    const changed = data.items.find(
      (item) => item.kind === 'changed' && item.changes.staffNote,
    )!;
    expect(changed).toMatchObject({
      changes: { staffNote: { from: null, to: '窓ぎわを希望' } },
      actor: { kind: 'member', name: 'staffの人' },
      deviceName: null,
    });
    expect(data.items.at(-1)!.kind).toBe('created');
    const seen = await get<ReservationHistory>(
      `/reservations/${id}/events`,
      store.viewer.call,
    );
    expect(JSON.stringify(seen.data)).not.toContain('窓ぎわ');
    expect(
      seen.data.items.find((item) => item.id === changed.id)!.changes.staffNote,
    ).toEqual({ from: null, to: null });

    const first = await get<ReservationHistory>(
      `/reservations/${id}/events?limit=1`,
    );
    const next = await get<ReservationHistory>(
      `/reservations/${id}/events?limit=1&cursor=${first.data.nextCursor}`,
    );
    expect(next.data.items[0].id).not.toBe(first.data.items[0].id);
  });
});

describe('空席の問い合わせ', () => {
  const ask = async (query: string, call?: Caller) =>
    (await get<StoreAvailability>(`/availability?date=${DATE}&${query}`, call))
      .data;

  it('希望の時刻の空きを席の種類ごとの数で答え、満席なら別の時刻・別の日・待ちを案内する', async () => {
    const open = await ask('partySize=2&minute=1140');
    expect(open.alternatives).toBeNull();
    expect(open.seatTypes[0]).toMatchObject({
      isAvailable: true,
      remainingTables: 3,
    });

    for (let i = 0; i < 2; i += 1)
      await book({ startMs: store.at(17, 0), partySize: 4 });
    for (let i = 0; i < 2; i += 1)
      await book({ startMs: store.at(19, 0), partySize: 4 });
    const full = await ask('partySize=4&minute=1080');
    expect(full.slots.find((slot) => slot.minute === 1080)).toMatchObject({
      isAvailable: false,
      reason: 'full',
    });
    expect(full.seatTypes[0]).toMatchObject({
      isAvailable: false,
      remainingTables: 0,
    });
    expect(full.alternatives).toMatchObject({ canWait: true, stores: [] });
    expect(full.alternatives!.times.map((time) => time.minute)).toContain(
      21 * 60,
    );
    expect(full.alternatives!.days[0]).toMatchObject({ minute: 1080 });
  });

  it('«ほかの店も案内する» を選んだ同じ事業者の店を案内する', async () => {
    const sister = await createTestStore(api);
    await api.db.stores.update({
      where: { id: sister.storeId },
      data: {
        organization_id: store.organizationId,
        restaurant_id: await createTestRestaurant(api, '二号店'),
        verification_status: 'verified',
        verified_at: new Date(),
      },
      select: { id: true },
    });
    const group = await api.db.store_groups.create({
      data: {
        organization_id: store.organizationId,
        name: '近くの店',
        shares_availability: true,
      },
    });
    await api.db.store_group_members.createMany({
      data: [store.storeId, sister.storeId].map((store_id) => ({
        group_id: group.id,
        store_id,
      })),
    });
    for (let i = 0; i < 2; i += 1)
      await book({ startMs: store.at(18, 0), partySize: 4 });
    const { alternatives } = await ask('partySize=4&minute=1080');
    expect(alternatives!.stores).toEqual([
      expect.objectContaining({ name: '二号店', minute: 1080 }),
    ]);
  });

  describe('断った数', () => {
    const body = { date: DATE, minute: 1080, partySize: 4, source: 'phone' };
    const decline = async (extra: object = {}, call = store.staff.call) => {
      const input = { id: randomUUID(), ...body, ...extra };
      return call<DeclinedRecord>(
        'post',
        store.path('/declined-requests'),
        input,
      );
    };
    const cancel = (id: string, call = store.staff.call) =>
      call('delete', store.path(`/declined-requests/${id}`));
    const declined = async () =>
      (await get<DeclinedSummary>(`/declined-requests?${WEEK}`)).data;
    beforeEach(async () => {
      for (let i = 0; i < 2; i += 1)
        await book({ startMs: store.at(18, 0), partySize: 4 });
    });

    it('理由と時間帯ごとに数える。客が誰かは残さない', async () => {
      const replies = [
        await decline(),
        await decline(),
        await decline({ partySize: 9 }),
        await decline({ minute: 9 * 60 }),
      ];
      expect(replies.map(({ status, data }) => [status, data.isFull])).toEqual([
        [200, true],
        [200, true],
        [200, true],
        // 営業時間の外は、満席によるお断りに数えない。画面はその旨を表示する
        [200, false],
      ]);
      const data = await declined();
      expect(data).toMatchObject({
        count: 4,
        covers: 21,
        recoveredCount: 0,
        byDate: [{ date: DATE, count: 4, covers: 21 }],
        byHour: [
          { hour: 9, count: 1, covers: 4 },
          { hour: 18, count: 3, covers: 17 },
        ],
        bySource: [{ source: 'phone', count: 4 }],
      });
      expect(data.byReason[0]).toMatchObject({ reason: 'full', count: 2 });
      const refused = await decline({}, store.viewer.call);
      expect(refused.status).toBe(403);
    });

    it('同じ登録画面から何度記録しても 1 件で、最後の内容が残る（#2303）', async () => {
      const id = randomUUID();
      const replies = await Promise.all([decline({ id }), decline({ id })]);
      expect(replies.map(({ status }) => status)).toEqual([200, 200]);
      await decline({ id, partySize: 3, source: 'walk_in' });
      expect(await declined()).toMatchObject({
        count: 1,
        covers: 3,
        bySource: [{ source: 'walk_in', count: 1 }],
      });
      await decline();
      expect((await declined()).count).toBe(2);
    });

    it('記録を取り消せる。ほかの店舗の記録は消えず、権限の無い人は取り消せない（#2303）', async () => {
      const { data: kept } = await decline();
      const { data: mistake } = await decline();
      const other = await createTestStore(api);
      const elsewhere = await other.staff.call(
        'delete',
        other.path(`/declined-requests/${kept.id}`),
      );
      expect(elsewhere.status).toBe(204);
      expect((await cancel(kept.id, store.viewer.call)).status).toBe(403);
      // 返事が届かずに押し直しても、失敗にしない
      for (let i = 0; i < 2; i += 1)
        expect((await cancel(mistake.id)).status).toBe(204);
      expect((await declined()).count).toBe(1);
    });

    it('その日の記録を 1 件ずつ返す。店舗の記録は取り消せる ID を付け、満席に数えない理由も含める（#2303）', async () => {
      const entries = async (date = DATE, call = store.staff.call) =>
        call<DeclinedEntries>(
          'get',
          store.path(`/declined-requests/records?date=${date}`),
        );
      const { data: first } = await decline();
      const { data: early } = await decline({ minute: 9 * 60, partySize: 2 });
      // ネット予約で断った組。件数には入るが、店舗では取り消せない
      await api.db.declined_requests.create({
        data: {
          store_id: store.storeId,
          service_date: new Date(DATE),
          start_minute: null,
          party_size: 6,
          source: 'store_page',
          reason: 'no_table_for_party',
        },
      });
      await book({ id: first.id, startMs: store.at(20, 0), partySize: 4 });
      const { data } = await entries();
      const recordedMs = expect.any(Number) as number;
      expect(data).toEqual({
        hasMore: false,
        items: [
          {
            id: expect.any(String) as string,
            requestId: early.id,
            minute: 9 * 60,
            partySize: 2,
            source: 'phone',
            reason: 'outside_hours',
            isFull: false,
            isRecovered: false,
            recordedMs,
          },
          expect.objectContaining({
            requestId: first.id,
            minute: 1080,
            isFull: true,
            isRecovered: true,
          }),
          expect.objectContaining({
            requestId: null,
            minute: null,
            source: 'store_page',
            isFull: true,
          }),
        ],
      });
      expect(Math.abs(data.items[0].recordedMs - Date.now())).toBeLessThan(
        60_000,
      );
      await cancel(early.id);
      const left = (await entries()).data.items;
      expect(left.map(({ requestId }) => requestId)).toEqual([first.id, null]);
      // 別の日・別の店舗の記録は含めない
      expect((await entries('2026-01-01')).data.items).toEqual([]);
      const other = await createTestStore(api);
      const elsewhere = await other.staff.call<DeclinedEntries>(
        'get',
        other.path(`/declined-requests/records?date=${DATE}`),
      );
      expect(elsewhere.data.items).toEqual([]);
      expect((await entries('today')).status).toBe(400);
    });

    it('断った後に同じ登録画面で予約できたら、その後に予約できた組に数える（#2303）', async () => {
      const { data: record } = await decline();
      await decline();
      await book({ id: record.id, startMs: store.at(20, 0), partySize: 4 });
      expect(await declined()).toMatchObject({ count: 2, recoveredCount: 1 });
      // 登録の返事が届かないまま、お断りも記録した場合
      const id = await book({ startMs: store.at(20, 0), partySize: 4 });
      await decline({ id });
      expect(await declined()).toMatchObject({ count: 3, recoveredCount: 2 });
    });

    it('登録を元に戻したら、その後に予約できた組から外れる。後から記録しても数えない（#2303）', async () => {
      const recovered = async () => {
        const { data } = await get<DeclinedEntries>(
          `/declined-requests/records?date=${DATE}`,
        );
        const { count, recoveredCount } = await declined();
        const marks = data.items.filter(({ isRecovered }) => isRecovered);
        return [count, recoveredCount, marks.length];
      };
      const register = async (id: string) => {
        const { mutationId: batchId } = await send(
          store.newReservation({ id, startMs: store.at(20, 0), partySize: 4 }),
        );
        return () => send({ type: 'batch.undo', batchId });
      };
      const { data: record } = await decline();
      const undo = await register(record.id);
      expect(await recovered()).toEqual([1, 1, 1]);
      await undo();
      expect(await recovered()).toEqual([1, 0, 0]);
      // 元に戻した後に «お断り» を記録した場合
      const later = randomUUID();
      await (
        await register(later)
      )();
      await decline({ id: later });
      expect(await recovered()).toEqual([2, 0, 0]);
      // お客様の都合で取り消された予約は、一度受けた予約として数える
      const { data: kept } = await decline();
      await register(kept.id);
      await send({ type: 'reservation.action', id: kept.id, action: 'cancel' });
      expect(await recovered()).toEqual([3, 1, 1]);
    });
  });
});

describe('まとめて動かす', () => {
  it('予行 → 差分 → 適用 → 1 回で戻す', async () => {
    const ids = [
      await book({ startMs: store.at(17, 0), partySize: 4 }),
      await book({ startMs: store.at(19, 0), partySize: 4 }),
    ];
    await settle();
    const before = await store.readLedger();
    const plan = await store.staff.call<MovePlan>(
      'post',
      store.path('/reservations/move-plan'),
      {
        date: DATE,
        ids,
        shiftMinutes: 30,
      },
    );
    expect(plan.status).toBe(200);
    expect(plan.data.problems).toEqual([]);
    expect(plan.data.moves.map((move) => move.to.startMs)).toEqual([
      store.at(17, 30),
      store.at(19, 30),
    ]);
    // 予行では何も変わらない
    expect((await store.readLedger()).seq).toBe(before.seq);

    const applied = await send(plan.data.command!);
    const after = await store.readLedger();
    expect(ids.map((id) => after.reservations[id].startMs)).toEqual([
      store.at(17, 30),
      store.at(19, 30),
    ]);

    await send({ type: 'batch.undo', batchId: applied.mutationId });
    const undone = await store.readLedger();
    for (const id of ids) {
      expect(undone.reservations[id].startMs).toBe(
        before.reservations[id].startMs,
      );
      expect(undone.seats[id]).toEqual(before.seats[id]);
    }
  });

  it('動かすものを言わない・見るだけの人は断る', async () => {
    const path = store.path('/reservations/move-plan');
    const empty = await store.staff.call('post', path, { date: DATE });
    expect([empty.status, empty.code]).toEqual([400, 'VALIDATION_ERROR']);
    const viewer = await store.viewer.call('post', path, {
      date: DATE,
      ids: [randomUUID()],
      shiftMinutes: 30,
    });
    expect(viewer.status).toBe(403);
  });
});

describe('申し送り', () => {
  const path = (suffix = '') => store.path(`/handover-notes${suffix}`);
  const write = (extra: object = {}) =>
    store.staff.call<HandoverNote>('post', path(), {
      id: randomUUID(),
      serviceDate: DATE,
      body: '奥の個室は 20 時まで暖房の点検',
      ...extra,
    });
  const notesOf = async (date: string, call: Caller = store.staff.call) =>
    (await call<HandoverNotes>('get', path(`?date=${date}`))).data.items;

  it('書いた日から «この日まで» 出て、固定したものが先に来る。送り直しても 1 件', async () => {
    const id = randomUUID();
    const first = await write({ id, showUntil: addDays(DATE, 2) });
    expect(first.data).toMatchObject({
      id,
      authorName: 'staffの人',
      isReadByMe: false,
      readBy: [],
    });
    await write({ id, showUntil: addDays(DATE, 2) });
    const pinned = await write({
      isPinned: true,
      body: '玄関の鍵は新しいほう',
    });
    await write({ body: 'その日だけ' });
    const today = await notesOf(DATE);
    expect(today).toHaveLength(3);
    expect(today[0].id).toBe(pinned.data.id);
    expect((await notesOf(addDays(DATE, 2))).map((note) => note.id)).toEqual([
      id,
    ]);
    expect(await notesOf(addDays(DATE, 3))).toEqual([]);
  });

  it('読んだ人が残り、本文を直すと取り直す。開いている端末へ番号で知らせる', async () => {
    const { id } = (await write()).data;
    const read = await store.manager.call<HandoverNote>(
      'post',
      path(`/${id}/read`),
    );
    expect(read.data).toMatchObject({
      isReadByMe: true,
      readBy: [{ name: 'managerの人' }],
    });
    const pinned = await store.staff.call<HandoverNote>(
      'patch',
      path(`/${id}`),
      { isPinned: true },
    );
    expect(pinned.data).toMatchObject({
      isPinned: true,
      isReadByMe: false,
      readBy: [{ name: 'managerの人' }],
    });
    const edited = await store.staff.call<HandoverNote>(
      'patch',
      path(`/${id}`),
      { body: '点検は 21 時まで' },
    );
    expect(edited.data.readBy).toEqual([]);
    const { seq } = await store.readLedger();
    expect(seq).toBe(4);
    expect((await store.staff.call('delete', path(`/${id}`))).status).toBe(204);
    expect(await notesOf(DATE)).toEqual([]);
    expect(
      (await store.staff.call('patch', path(`/${id}`), { body: 'x' })).status,
    ).toBe(404);
  });

  it('客のことを見られない人には本文を出さない。書けるのもスタッフから', async () => {
    await write();
    const [note] = await notesOf(DATE, store.viewer.call);
    expect(note.body).toBeNull();
    const refused = await store.viewer.call('post', path(), {
      id: randomUUID(),
      serviceDate: DATE,
      body: 'x',
    });
    expect(refused.status).toBe(403);
    const other = await createTestStore(api);
    const theirs = await other.owner.call(
      'delete',
      other.path(`/handover-notes/${note.id}`),
    );
    expect(theirs.status).toBe(404);
  });
});

describe('来店の実績', () => {
  const past = async (
    count: number,
    result: Partial<Record<'status' | 'cancelled_by' | 'source', string>>,
    extra: { partySize?: number; daysAhead?: number } = {},
  ) => {
    const start = store.at(18, 0, addDays(DATE, -20));
    await api.db.reservations.createMany({
      data: Array.from({ length: count }, () => ({
        id: randomUUID(),
        store_id: store.storeId,
        code: randomUUID().slice(0, 8).toUpperCase(),
        source: 'phone',
        status: 'left',
        party_size: extra.partySize ?? 2,
        start_at: new Date(start),
        end_at: new Date(start + 7200_000),
        service_date: new Date(addDays(DATE, -20)),
        created_at: new Date(start - (extra.daysAhead ?? 7) * 86400_000),
        confirmed_at: new Date(start - 86400_000),
        ...result,
      })),
    });
  };
  const outlook = () =>
    store.staff.call<AttendanceOutlook>(
      'get',
      store.path(`/reservations/attendance?date=${DATE}`),
    );

  it('条件の近い過去の予約から割合を出す。足りなければ条件を外し、客の行動でない取消は数えない', async () => {
    store = await createTestStore(api);
    // 名前と電話番号があるので、顧客とつながる
    const command = store.newReservation();
    await store.staff.call(
      'post',
      store.path('/mutations'),
      store.mutation(command),
    );
    await past(27, {});
    await past(3, { status: 'no_show' });
    await past(10, { status: 'cancelled', cancelled_by: 'store' });
    await past(10, { source: 'walk_in' });
    await settle();
    const few = await outlook();
    expect(few.data.items).toEqual([
      {
        reservationId: command.id,
        guest: { visitCount: 0, noShowCount: 0, cancelCount: 0 },
        basis: {
          matched: ['isSecured', 'lead', 'party', 'route'],
          total: 30,
          noShow: 3,
          cancelled: 0,
          noShowRate: 0.1,
          cancelRate: 0,
        },
      },
    ]);
    // 4 名の予約は過去に無いので、同じくらい前に受けた予約の全部で見る
    const big = store.newReservation({
      startMs: store.at(20, 30),
      partySize: 4,
      details: {},
    });
    await store.staff.call(
      'post',
      store.path('/mutations'),
      store.mutation(big),
    );
    const { data } = await outlook();
    expect(data.items).toHaveLength(2);
    expect(data.items[1].basis).toMatchObject({
      matched: ['isSecured', 'lead'],
      total: 30,
    });
  });

  it('ほかの店の実績は混ぜない', async () => {
    store = await createTestStore(api);
    await past(40, {});
    store = await createTestStore(api);
    await store.staff.call(
      'post',
      store.path('/mutations'),
      store.mutation(store.newReservation({ details: {} })),
    );
    const { data } = await outlook();
    expect(data.items[0]).toMatchObject({
      guest: null,
      basis: { matched: [], total: 0, noShowRate: null },
    });
  });
});
