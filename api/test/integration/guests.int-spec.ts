import { randomUUID } from 'node:crypto';
import type {
  GuestContact,
  GuestDetail,
  GuestDuplicates,
  GuestList,
  GuestLookup,
  GuestVisits,
} from '@shared/contracts/guests';
import type {
  BroadcastCount,
  BroadcastDraft,
  BroadcastList,
  MessageList,
} from '@shared/contracts/messaging';
import type { ReservationChanges } from '@shared/domain/ledger/commands';
import { PERSONAL_FIELDS } from '@shared/domain/ledger/types';
import { addDays } from '@shared/domain/serviceDate';
import { BusinessTransaction } from '../../src/core/business';
import {
  LedgerWriter,
  OutboxDispatcher,
  PracticeStore,
} from '../../src/core/ledger';
import { GuestLinkerService } from '../../src/v1/business/guests/guest-linker.service';
import { GuestRetentionService } from '../../src/v1/business/guests/guest-retention.service';
import { ERASED_NAME } from '../../src/v1/business/guests/guest-eraser.service';
import { GuestsRepository } from '../../src/v1/business/guests/guests.repository';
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
  store = await createTestStore(api, { tables: 6 });
});

/** 積まれた «結び付け» と «数え直し» が無くなるまで待つ */
const settle = async () => {
  for (let i = 0; i < 5; i++) {
    if ((await api.get(OutboxDispatcher).drain()) === 0) return;
  }
};
type Details = Parameters<TestStore['newReservation']>[0];
const book = async (extra: Details = {}) => {
  const command = store.newReservation(extra);
  const reply = await store.staff.call(
    'post',
    store.path('/mutations'),
    store.mutation(command),
  );
  expect(reply.data.results[0]).toMatchObject({ outcome: 'applied' });
  await settle();
  return command.id;
};
const act = async (
  command: Parameters<TestStore['mutation']>[0],
  serviceDate = DATE,
) => {
  const reply = await store.manager.call(
    'post',
    store.path('/mutations'),
    store.mutation(command, { serviceDate }),
  );
  expect(reply.data.results[0].reason).toBeNull();
  await settle();
};
const YESTERDAY = addDays(DATE, -8);
type Action = Extract<
  Parameters<TestStore['mutation']>[0],
  { type: 'reservation.action' }
>['action'];
/** 来る前の予約は着席にできないので、昨日の予約だったことにする */
const makePast = (id: string) =>
  api.db.$executeRaw`
    UPDATE booking.reservations SET start_at = start_at - interval '8 days',
      end_at = end_at - interval '8 days', service_date = service_date - 8 WHERE id = ${id}::uuid`;
const move = (id: string, action: Action, billAmount?: number) =>
  act({ type: 'reservation.action', id, action, billAmount }, YESTERDAY);
const guestOf = async (reservationId: string) => {
  const row = await api.db.reservations.findUniqueOrThrow({
    where: { id: reservationId },
  });
  return row.guest_id;
};
const addGuest = async (extra: object = {}) => {
  const id = randomUUID();
  const reply = await store.staff.call<GuestDetail>(
    'post',
    store.path('/guests'),
    { id, name: '見本 太郎', phoneE164: '+819011112222', ...extra },
  );
  expect(reply.status).toBe(201);
  return reply.data;
};
const list = (query = '', call = store.manager.call) =>
  call<GuestList>('get', store.path(`/guests${query}`));
const detail = (id: string, call = store.manager.call) =>
  call<GuestDetail>('get', store.path(`/guests/${id}`));

describe('予約と顧客の結び付け', () => {
  it('同じ番号・同じ名前の予約は 1 人にまとまり、来店の回数を数える', async () => {
    const [a, b] = [
      await book({ startMs: store.at(17) }),
      await book({
        startMs: store.at(19, 30),
        details: {
          guestName: 'やまだ　花子',
          guestPhoneE164: '+819000000000',
          allergies: ['えび'],
        },
      }),
    ];
    const guestId = await guestOf(a);
    expect(guestId).not.toBeNull();
    // «山田 花子» と «やまだ 花子» は読みが分からないので別の人。同じ番号の候補として出す
    expect(await guestOf(b)).not.toBe(guestId);
    const { data } = await detail(guestId!);
    expect(data.duplicates).toMatchObject([{ reason: 'phone' }]);

    const c = await book({ startMs: store.at(21), partySize: 4 });
    expect(await guestOf(c)).toBe(guestId);
    await makePast(a);
    await move(a, 'seat');
    expect((await detail(guestId!)).data).toMatchObject({
      visitCount: 1,
      autoTags: [],
    });
    await move(a, 'undo_seat');
    expect((await detail(guestId!)).data.visitCount).toBe(0);
  });

  it('家族の番号でも、名前の違う人の来店とアレルギーを混ぜない', async () => {
    const mother = await book({
      details: {
        guestName: '見本 花子',
        guestPhoneE164: '+819000000001',
        allergies: ['そば'],
      },
    });
    const son = await book({
      startMs: store.at(20),
      details: { guestName: '見本 一郎', guestPhoneE164: '+819000000001' },
    });
    expect(await guestOf(son)).not.toBe(await guestOf(mother));
    const { data } = await store.staff.call<GuestLookup>(
      'get',
      store.path('/guests/lookup?phone=%2B819000000001'),
    );
    expect(data.items.map(({ name, allergies }) => [name, allergies])).toEqual(
      expect.arrayContaining([
        ['見本 花子', ['そば']],
        ['見本 一郎', []],
      ]),
    );
  });

  it('名前だけの予約からは作らない。同時に 2 件入っても 2 人にならない', async () => {
    const id = await book({ details: { guestName: '山田' } });
    expect(await guestOf(id)).toBeNull();
    const twins = [store.at(17), store.at(20)].map((startMs) =>
      store.newReservation({ startMs }),
    );
    await Promise.all(
      twins.map((command) =>
        store.staff.call(
          'post',
          store.path('/mutations'),
          store.mutation(command),
        ),
      ),
    );
    await settle();
    const ids = await Promise.all(twins.map(({ id }) => guestOf(id)));
    expect(ids[0]).not.toBeNull();
    expect(ids[1]).toBe(ids[0]);
  });
});

// #2364 自動の処理が予約を読んでから書き込むまでの間に、担当者が同じ予約を保存する
describe('結び付けの途中で、店が予約と顧客を直す', () => {
  afterEach(() => jest.restoreAllMocks());
  /** 自動の処理が予約に書き込む直前に、1 回だけ `work` を行う */
  const beforeLink = (work: () => Promise<unknown>) => {
    const writer = api.get(LedgerWriter);
    const write = writer.write.bind(writer);
    let isDone = false;
    jest.spyOn(writer, 'write').mockImplementation(async (input) => {
      const { actor } = input;
      if (!isDone && actor?.kind === 'system' && actor.job === 'guest_link') {
        isDone = true;
        await work();
      }
      return write(input);
    });
    return () => isDone;
  };
  /** 送信の終わりは待たない（自動の処理の途中から呼ぶため） */
  const save = async (command: Parameters<TestStore['mutation']>[0]) => {
    const reply = await store.staff.call(
      'post',
      store.path('/mutations'),
      store.mutation(command),
    );
    expect(reply.data.results[0].reason).toBeNull();
  };
  const choose = (id: string, changes: object) =>
    save({ type: 'reservation.update', id, changes });
  /** 画面と同じ形の保存。登録した直後の画面（結び付けの前の版と値）で、`occurredMs` に押した */
  const press = async (
    id: string,
    changes: ReservationChanges,
    values: ReservationChanges,
    occurredMs = Date.now(),
  ) => {
    const reply = await store.staff.call(
      'post',
      store.path('/mutations'),
      store.mutation(
        {
          type: 'reservation.update',
          id,
          changes,
          base: { lockNo: 0, values },
        },
        { occurredMs },
      ),
    );
    return reply.data.results[0];
  };
  const CALLER = { guestName: '山田 花子', guestPhoneE164: '+819000000000' };
  const visitsOf = async (id: string) => {
    const { data } = await store.manager.call<GuestVisits>(
      'get',
      store.path(`/guests/${id}/visits`),
    );
    return data.items.map(({ reservationId }) => reservationId);
  };

  it('担当者が選んだ顧客のまま残り、予約のアレルギーと同意も、選んだ顧客だけに付く', async () => {
    const caller = await addGuest({
      name: '山田 花子',
      phoneE164: '+819000000000',
    });
    const chosen = await addGuest({
      name: '見本 一郎',
      phoneE164: '+819011113333',
    });
    const command = store.newReservation({
      details: { ...CALLER, allergies: ['えび'] },
    });
    const isMixed = beforeLink(async () => {
      await api.db.guest_consents.create({
        data: {
          store_id: store.storeId,
          reservation_id: command.id,
          kind: 'marketing',
          version: '1',
          is_granted: true,
          channel: 'web',
        },
      });
      await choose(command.id, { guestId: chosen.id });
    });
    await save(command);
    await settle();
    expect(isMixed()).toBe(true);

    expect(await guestOf(command.id)).toBe(chosen.id);
    expect(await visitsOf(chosen.id)).toEqual([command.id]);
    expect(await visitsOf(caller.id)).toEqual([]);
    expect((await detail(chosen.id)).data).toMatchObject({
      allergies: ['えび'],
      marketingOptIn: true,
    });
    expect((await detail(caller.id)).data).toMatchObject({
      allergies: [],
      marketingOptIn: false,
    });
  });

  it('顧客の決まっていた予約で、担当者が別の顧客に替えても、前の顧客には何も足さない', async () => {
    const before = await addGuest({
      name: '山田 花子',
      phoneE164: '+819000000000',
    });
    const after = await addGuest({
      name: '見本 一郎',
      phoneE164: '+819011113333',
    });
    const command = store.newReservation({ details: CALLER });
    await save(command);
    await settle();
    expect(await guestOf(command.id)).toBe(before.id);
    await api.db.reservations.update({
      where: { id: command.id },
      data: { allergies: ['えび'] },
    });
    const transaction = api.get(BusinessTransaction);
    const run = transaction.run.bind(transaction);
    // 自動の処理が予約を読んだ後、書き込みを始める直前に、店が保存する
    const spy = jest
      .spyOn(transaction, 'run')
      .mockImplementationOnce(async (work, options) => {
        await choose(command.id, { guestId: after.id });
        return run(work, options);
      });
    await api.get(GuestLinkerService).link(command.id);
    expect(spy).toHaveBeenCalled();
    await settle();
    expect(await guestOf(command.id)).toBe(after.id);
    expect((await detail(before.id)).data.allergies).toEqual([]);
    expect((await detail(after.id)).data.allergies).toEqual(['えび']);
  });

  it('誤登録として消した予約からは顧客を作らない。元に戻したら結び付ける', async () => {
    const command = store.newReservation({ details: CALLER });
    const removal = store.mutation({
      type: 'reservation.action',
      id: command.id,
      action: 'delete',
    });
    const isMixed = beforeLink(async () => {
      const { data } = await store.manager.call(
        'post',
        store.path('/mutations'),
        removal,
      );
      expect(data.results[0].reason).toBeNull();
    });
    await save(command);
    await settle();
    expect(isMixed()).toBe(true);
    expect((await list()).data.items).toEqual([]);
    const [{ mutationId: batchId }] = removal.mutations;
    await store.manager.call(
      'post',
      store.path('/mutations'),
      store.mutation({ type: 'batch.undo', batchId }),
    );
    await settle();
    expect(await guestOf(command.id)).not.toBeNull();
    expect((await list()).data.items).toHaveLength(1);
  });

  it('初めての番号の予約でも、使わない顧客を一覧に増やさない', async () => {
    const chosen = await addGuest();
    const command = store.newReservation({ details: CALLER });
    const isMixed = beforeLink(() =>
      choose(command.id, { guestId: chosen.id }),
    );
    await save(command);
    await settle();
    expect(isMixed()).toBe(true);
    expect(await guestOf(command.id)).toBe(chosen.id);
    expect((await list()).data.items.map(({ id }) => id)).toEqual([chosen.id]);
  });

  it('聞き違えた電話番号を直した予約は、直した後の番号の顧客に付く', async () => {
    const wrong = await addGuest({
      name: '山田 花子',
      phoneE164: '+819000000000',
    });
    const right = await addGuest({
      name: '山田 花子',
      phoneE164: '+819000000009',
    });
    const command = store.newReservation({ details: CALLER });
    const isMixed = beforeLink(() =>
      choose(command.id, { guestPhoneE164: '+819000000009' }),
    );
    await save(command);
    await settle();
    expect(isMixed()).toBe(true);
    expect(await guestOf(command.id)).toBe(right.id);
    expect(await visitsOf(wrong.id)).toEqual([]);
  });

  it('店が顧客に入れた電話番号を、予約の番号で上書きしない', async () => {
    const email = 'hana@example.com';
    const known = await addGuest({ name: '山田 花子', phoneE164: null, email });
    const repository = api.get(GuestsRepository);
    const findByContact = repository.findByContact.bind(repository);
    const typed: string[] = [];
    let isTyping = false;
    // 自動の処理が顧客を探し終えるたびに、店が番号を入れ直す
    jest
      .spyOn(repository, 'findByContact')
      .mockImplementation(async (...args) => {
        const groups = await findByContact(...args);
        // 店の操作の中でも、重複を調べるために呼ばれる
        if (isTyping) return groups;
        isTyping = true;
        const phoneE164 = `+81901111000${typed.length}`;
        const { lock_no: lockNo } = await api.db.guests.findUniqueOrThrow({
          where: { id: known.id },
        });
        const saved = await store.manager.call(
          'patch',
          store.path(`/guests/${known.id}`),
          { lockNo, phoneE164 },
        );
        expect(saved.status).toBe(200);
        typed.push(phoneE164);
        isTyping = false;
        return groups;
      });
    const command = store.newReservation({
      details: { ...CALLER, guestEmail: email },
    });
    await save(command);
    await settle();
    expect(typed.length).toBeGreaterThan(0);
    expect(await guestOf(command.id)).toBe(known.id);
    const row = await api.db.guests.findUniqueOrThrow({
      where: { id: known.id },
    });
    expect(row.phone_e164).toBe(typed[typed.length - 1]);
  });

  // 押した保存がサーバーに届く前に、自動の処理が確定する
  it.each([
    ['すぐに届いた', 1],
    ['切れていた端末から後で届いた', 60_000],
  ])(
    '自動の結び付けが先に確定しても、担当者が選んだ顧客になる（保存は%s）',
    async (_, lateMs) => {
      const caller = await addGuest({
        name: '山田 花子',
        phoneE164: '+819000000000',
      });
      const chosen = await addGuest({
        name: '見本 一郎',
        phoneE164: '+819011113333',
        allergies: ['そば'],
      });
      const command = store.newReservation({ details: CALLER });
      await save(command);
      await settle();
      expect(await guestOf(command.id)).toBe(caller.id);
      const linked = await api.db.reservation_events.findFirstOrThrow({
        where: { reservation_id: command.id, actor_name: 'guest_link' },
      });
      const result = await press(
        command.id,
        { guestId: chosen.id, guestName: '見本 一郎', allergies: ['そば'] },
        { guestId: null, guestName: '山田 花子', allergies: [] },
        linked.occurred_at.getTime() - lateMs,
      );
      await settle();
      expect(result).toMatchObject({
        outcome: 'merged',
        code: 'fields_merged',
      });
      expect(await guestOf(command.id)).toBe(chosen.id);
      expect(await visitsOf(chosen.id)).toEqual([command.id]);
      expect(await visitsOf(caller.id)).toEqual([]);
      expect((await detail(caller.id)).data.allergies).toEqual([]);
      expect(
        await api.db.inbox_items.count({
          where: { store_id: store.storeId, kind: 'offline_conflict' },
        }),
      ).toBe(0);
    },
  );

  // 替えた時刻によって結果が変わらないように、途中で替えたときと同じものを、選んだ顧客に足す
  it('結び付けが終わった後に別の顧客へ替えても、予約のアレルギーが選んだ顧客に付く', async () => {
    const chosen = await addGuest({
      name: '見本 一郎',
      phoneE164: '+819011113333',
    });
    const id = await book({ details: { ...CALLER, allergies: ['えび'] } });
    expect(await guestOf(id)).not.toBe(chosen.id);
    await choose(id, { guestId: chosen.id });
    await settle();
    expect(await guestOf(id)).toBe(chosen.id);
    expect(await visitsOf(chosen.id)).toEqual([id]);
    expect((await detail(chosen.id)).data.allergies).toEqual(['えび']);
  });

  it('やり直しても書けなかったときは、何が起きたかが分かる名前を送信の記録に残す', async () => {
    const command = store.newReservation({ details: CALLER });
    const writer = api.get(LedgerWriter);
    const write = writer.write.bind(writer);
    let memo = 0;
    // 自動の処理が書き込む直前に、毎回、店が予約のメモを直す
    const spy = jest
      .spyOn(writer, 'write')
      .mockImplementation(async (input) => {
        const { actor } = input;
        if (actor?.kind === 'system' && actor.job === 'guest_link') {
          memo += 1;
          await choose(command.id, { staffNote: `メモ ${memo}` });
        }
        return write(input);
      });
    await save(command);
    await settle();
    const failed = await api.db.outbox.findFirstOrThrow({
      where: { store_id: store.storeId, topic: 'guest.link' },
      orderBy: { id: 'desc' },
    });
    expect(failed).toMatchObject({
      status: 'pending',
      last_error: 'GuestLinkChanged',
    });
    // 店が直し終えれば、送信待ちの列のやり直しで結び付く
    spy.mockRestore();
    await api.db.outbox.update({
      where: { id: failed.id },
      data: { next_attempt_at: new Date() },
    });
    await settle();
    expect(await guestOf(command.id)).not.toBeNull();
  });

  it.each([
    ['画面と同じ形の', true],
    ['直す前の値を送らない', false],
  ])(
    '登録の直後に%s保存を続けても、12 件すべてが選んだ顧客になる',
    async (_, isScreen) => {
      const chosen = await addGuest();
      const commands = Array.from({ length: 12 }, (_, index) =>
        store.newReservation({
          startMs: store.at(index < 6 ? 17 : 19, 30),
          details: { ...CALLER, guestPhoneE164: `+8190000001${10 + index}` },
        }),
      );
      await Promise.all(
        commands.map(async (command) => {
          await save(command);
          if (!isScreen) return choose(command.id, { guestId: chosen.id });
          await press(command.id, { guestId: chosen.id }, { guestId: null });
        }),
      );
      await settle();
      const ids = await Promise.all(commands.map(({ id }) => guestOf(id)));
      expect(ids).toEqual(commands.map(() => chosen.id));
    },
  );
});

/** 画面からの 1 回の保存。返す ID で元に戻せる */
const save = async (command: Parameters<TestStore['mutation']>[0]) => {
  const body = store.mutation(command);
  const reply = await store.staff.call('post', store.path('/mutations'), body);
  expect(reply.data.results[0].reason).toBeNull();
  await settle();
  return body.mutations[0].mutationId;
};
const change = (id: string, changes: ReservationChanges) =>
  save({ type: 'reservation.update', id, changes });
const namesOf = async () =>
  (await list()).data.items.map(({ name, allergies }) => [name, allergies]);
const CALLER = {
  guestName: '山田 花子',
  guestPhoneE164: '+819000000000',
  allergies: ['えび'],
};

// #2393 自動の結び付けが終わった後に、担当者が別の顧客へ替える
describe('結び付けの後に、担当者が顧客を替える', () => {
  const other = () =>
    addGuest({ name: '見本 一郎', phoneE164: '+819011113333' });

  it('自動で登録した顧客は、一覧にも重複の候補にも残らない。元に戻すと、予約の内容で登録し直す', async () => {
    const chosen = await other();
    const id = await book({ details: CALLER });
    const caller = await guestOf(id);
    const batchId = await change(id, { guestId: chosen.id });
    expect(await namesOf()).toEqual([['見本 一郎', ['えび']]]);
    expect((await detail(caller!)).status).toBe(404);

    await save({ type: 'batch.undo', batchId });
    expect(await namesOf()).toEqual(
      expect.arrayContaining([
        ['山田 花子', ['えび']],
        ['見本 一郎', []],
      ]),
    );
    const again = await guestOf(id);
    expect([null, chosen.id]).not.toContain(again);
    expect((await detail(again!)).data).toMatchObject({ name: '山田 花子' });
  });

  it('予約で聞いたアレルギーを、元の顧客から外す。店舗が登録した内容と、ほかの予約で聞いた内容は残す', async () => {
    const caller = await addGuest({
      name: '山田 花子',
      phoneE164: '+819000000000',
      note: '常連',
    });
    const chosen = await other();
    const stays = await book({
      startMs: store.at(17),
      details: { ...CALLER, allergies: ['かに'] },
    });
    const id = await book({
      startMs: store.at(20),
      details: { ...CALLER, allergies: ['えび', 'かに'] },
    });
    expect(await guestOf(id)).toBe(caller.id);
    // 顧客を替える保存で、予約のアレルギーも直す
    await change(id, { guestId: chosen.id, allergies: ['そば'] });
    expect(await guestOf(stays)).toBe(caller.id);
    expect((await detail(caller.id)).data).toMatchObject({
      allergies: ['かに'],
      note: '常連',
    });
    expect((await detail(chosen.id)).data.allergies).toEqual(['そば']);
  });

  it.each<[string, () => Promise<string>]>([
    [
      '店舗が顧客を登録したときに入れた',
      async () =>
        (
          await addGuest({
            name: '山田 花子',
            phoneE164: '+819000000000',
            allergies: ['えび'],
          })
        ).id,
    ],
    [
      '記録の無い時期に店舗が登録した',
      async () => {
        const { id } = await addGuest({
          name: '山田 花子',
          phoneE164: '+819000000000',
        });
        const copy = randomUUID();
        // 操作の履歴は消せないため、登録の記録に項目の無い顧客を、同じ内容で作る
        const { organization_id } = await api.db.guests.findUniqueOrThrow({
          where: { id },
        });
        await api.db.guests.delete({ where: { id } });
        await api.db.guests.create({
          data: {
            id: copy,
            organization_id,
            name: '山田 花子',
            phone_e164: '+819000000000',
          },
        });
        await api.db.audit_logs.create({
          data: {
            organization_id,
            store_id: store.storeId,
            actor_kind: 'staff',
            action: 'guest.created',
            target_type: 'guest',
            target_id: copy,
          },
        });
        return copy;
      },
    ],
  ])('%s顧客のアレルギーは、外さない', async (_, add) => {
    const callerId = await add();
    const chosen = await other();
    const id = await book({ details: CALLER });
    expect(await guestOf(id)).toBe(callerId);
    await change(id, { guestId: chosen.id });
    expect((await detail(callerId)).data.allergies).toEqual(['えび']);
  });

  it('自動で登録した顧客を店舗が編集していたら残す。店舗が保存したアレルギーも残す', async () => {
    const chosen = await other();
    const ids = [
      await book({ startMs: store.at(17), details: CALLER }),
      await book({
        startMs: store.at(20),
        details: { ...CALLER, guestName: '佐藤 次郎' },
      }),
    ];
    const [noted, confirmed] = await Promise.all(ids.map(guestOf));
    const edit = async (guestId: string, input: object) => {
      const { lockNo } = (await detail(guestId)).data;
      const saved = await store.manager.call(
        'patch',
        store.path(`/guests/${guestId}`),
        { lockNo, ...input },
      );
      expect(saved.status).toBe(200);
    };
    await edit(noted!, { note: '窓側が好み' });
    await edit(confirmed!, { allergies: ['えび'] });
    for (const id of ids) await change(id, { guestId: chosen.id });
    expect((await detail(noted!)).data).toMatchObject({
      note: '窓側が好み',
      allergies: [],
    });
    expect((await detail(confirmed!)).data.allergies).toEqual(['えび']);
  });

  it('ほかの予約がある顧客は残す', async () => {
    const chosen = await other();
    const first = await book({ startMs: store.at(17), details: CALLER });
    const second = await book({ startMs: store.at(20), details: CALLER });
    const caller = await guestOf(first);
    expect(await guestOf(second)).toBe(caller);
    await change(second, { guestId: chosen.id });
    expect((await detail(caller!)).data.allergies).toEqual(['えび']);
    await change(first, { guestId: chosen.id });
    expect((await detail(caller!)).status).toBe(404);
  });

  it('お知らせの同意は、同意した連絡先の顧客に残し、替えた先の顧客へ移さない', async () => {
    const chosen = await other();
    const command = store.newReservation({
      details: { ...CALLER, guestEmail: 'hanako@example.com' },
    });
    await store.staff.call(
      'post',
      store.path('/mutations'),
      store.mutation(command),
    );
    await api.db.guest_consents.create({
      data: {
        store_id: store.storeId,
        reservation_id: command.id,
        kind: 'marketing',
        version: '1',
        is_granted: true,
        channel: 'web',
      },
    });
    await api.get(GuestLinkerService).link(command.id);
    await settle();
    const caller = await guestOf(command.id);
    await change(command.id, { guestId: chosen.id });
    expect((await detail(caller!)).data).toMatchObject({
      marketingOptIn: true,
      allergies: [],
    });
    expect((await detail(chosen.id)).data.marketingOptIn).toBe(false);
  });
});

// #2393 自動の結び付けが終わった後に、予約の電話番号を訂正する
describe('結び付けの後に、予約の電話番号を訂正する', () => {
  const RIGHT = '+819000000009';
  const addCaller = (phoneE164: string, extra: object = {}) =>
    addGuest({ name: '山田 花子', phoneE164, ...extra });

  it('訂正した番号の顧客に結び付け直す。訂正を取り消すと、元の顧客に戻る', async () => {
    const wrong = await addCaller(CALLER.guestPhoneE164);
    const right = await addCaller(RIGHT);
    const id = await book({ details: CALLER });
    expect(await guestOf(id)).toBe(wrong.id);
    const batchId = await change(id, { guestPhoneE164: RIGHT });
    expect(await guestOf(id)).toBe(right.id);
    expect((await detail(wrong.id)).data.allergies).toEqual([]);
    expect((await detail(right.id)).data.allergies).toEqual(['えび']);

    await save({ type: 'batch.undo', batchId });
    expect(await guestOf(id)).toBe(wrong.id);
    expect((await detail(right.id)).data.allergies).toEqual([]);
  });

  it.each([null, 'hanako@example.com'])(
    '訂正した番号の顧客がいなければ登録する。訂正前の番号で自動で登録した顧客は残さない（メールアドレス: %s）',
    async (guestEmail) => {
      const id = await book({ details: { ...CALLER, guestEmail } });
      const before = await guestOf(id);
      await change(id, { guestPhoneE164: RIGHT });
      const after = await guestOf(id);
      expect(after).not.toBe(before);
      const { items } = (await list()).data;
      expect(items.map(({ id: guestId }) => guestId)).toEqual([after]);
      const row = await api.db.guests.findUniqueOrThrow({
        where: { id: after! },
      });
      expect([row.phone_e164, row.email]).toEqual([RIGHT, guestEmail]);
    },
  );

  it('担当者が顧客を選択した予約は、訂正しても選択した顧客のままにする', async () => {
    const chosen = await addCaller('+819011113333');
    await addCaller(RIGHT);
    const id = await book({ details: CALLER });
    await change(id, { guestId: chosen.id });
    await change(id, { guestPhoneE164: RIGHT });
    expect(await guestOf(id)).toBe(chosen.id);
  });

  it('同じメールアドレスで、店舗が登録した顧客からは外さない', async () => {
    const email = 'hanako@example.com';
    const known = await addCaller(CALLER.guestPhoneE164, { email });
    const id = await book({ details: { ...CALLER, guestEmail: email } });
    await change(id, { guestPhoneE164: RIGHT });
    expect(await guestOf(id)).toBe(known.id);
  });

  it('顧客の付け替えを元に戻した後の訂正でも、訂正した番号の顧客に結び付け直す (#2405)', async () => {
    await addCaller(CALLER.guestPhoneE164);
    const right = await addCaller(RIGHT);
    const chosen = await addGuest({ name: '見本 一郎', phoneE164: null });
    const id = await book({ details: CALLER });
    const batchId = await change(id, { guestId: chosen.id });
    await save({ type: 'batch.undo', batchId });
    await change(id, { guestPhoneE164: RIGHT });
    expect(await guestOf(id)).toBe(right.id);
  });

  it('担当者の選択に、ほかの顧客への付け替えと「元に戻す」が続いても、選択した顧客のままにする (#2405)', async () => {
    const chosen = await addGuest({ name: '見本 一郎', phoneE164: null });
    const other = await addGuest({ name: '見本 二郎', phoneE164: null });
    await addCaller(RIGHT);
    const id = await book({ details: CALLER });
    await change(id, { guestId: chosen.id });
    const batchId = await change(id, { guestId: other.id });
    await save({ type: 'batch.undo', batchId });
    await change(id, { guestPhoneE164: RIGHT });
    expect(await guestOf(id)).toBe(chosen.id);
  });

  it('予約の番号を訂正していなければ、店舗が顧客の番号を変えても、結び付けを変えない', async () => {
    const known = await addCaller(CALLER.guestPhoneE164);
    const id = await book({ details: CALLER });
    const { lockNo } = (await detail(known.id)).data;
    await store.manager.call('patch', store.path(`/guests/${known.id}`), {
      lockNo,
      phoneE164: RIGHT,
    });
    await change(id, { allergies: ['えび', 'かに'] });
    expect(await guestOf(id)).toBe(known.id);
  });
});

// #2405 予約の連絡先は、顧客の空欄に自動で加わる。予約を訂正した後に、訂正の前の連絡先を残さない
describe('予約から顧客に加えた連絡先', () => {
  const RIGHT = '+819000000009';
  const EMAIL = 'hanako@example.com';
  const contactsOf = async (id: string) => {
    const row = await api.db.guests.findUniqueOrThrow({ where: { id } });
    return [row.phone_e164, row.email];
  };
  /** 連絡先を登録していない顧客を、担当者が選択する。予約の連絡先が顧客に加わる */
  const chooseBlank = async (extra: object = {}, details: object = {}) => {
    const guest = await addGuest({
      name: '見本 一郎',
      phoneE164: null,
      ...extra,
    });
    const id = await book({ details: { ...CALLER, ...details } });
    await change(id, { guestId: guest.id });
    return { id, guestId: guest.id };
  };

  it('予約の訂正に合わせて更新し、予約から消した連絡先は顧客からも外す', async () => {
    const { id, guestId } = await chooseBlank({}, { guestEmail: EMAIL });
    expect(await contactsOf(guestId)).toEqual([CALLER.guestPhoneE164, EMAIL]);
    await change(id, { guestPhoneE164: RIGHT });
    expect(await contactsOf(guestId)).toEqual([RIGHT, EMAIL]);
    await change(id, { guestEmail: null });
    expect(await contactsOf(guestId)).toEqual([RIGHT, null]);
  });

  it('別の顧客へ付け替えると、元の顧客から外す。元に戻すと、また加わる', async () => {
    const { id, guestId } = await chooseBlank();
    const other = await addGuest({ name: '見本 二郎', phoneE164: null });
    const batchId = await change(id, { guestId: other.id });
    expect(await contactsOf(guestId)).toEqual([null, null]);
    expect(await contactsOf(other.id)).toEqual([CALLER.guestPhoneE164, null]);
    await save({ type: 'batch.undo', batchId });
    expect(await contactsOf(guestId)).toEqual([CALLER.guestPhoneE164, null]);
    expect(await contactsOf(other.id)).toEqual([null, null]);
  });

  it('訂正した番号の顧客へ自動で結び付け直したときも、元の顧客から外す', async () => {
    const known = await addGuest({
      name: '山田 花子',
      phoneE164: null,
      email: EMAIL,
    });
    const right = await addGuest({ name: '山田 花子', phoneE164: RIGHT });
    const id = await book({ details: { ...CALLER, guestEmail: EMAIL } });
    expect(await guestOf(id)).toBe(known.id);
    await change(id, { guestPhoneE164: RIGHT, guestEmail: null });
    expect(await guestOf(id)).toBe(right.id);
    expect(await contactsOf(known.id)).toEqual([null, EMAIL]);
  });

  it('店舗が登録した連絡先と、予約から加わった後に店舗が保存した連絡先は、変えない', async () => {
    const registered = await chooseBlank({ phoneE164: CALLER.guestPhoneE164 });
    const edited = await chooseBlank({}, { guestPhoneE164: '+819000000003' });
    const { lockNo } = (await detail(edited.guestId)).data;
    const saved = await store.manager.call(
      'patch',
      store.path(`/guests/${edited.guestId}`),
      { lockNo, phoneE164: '+819000000003' },
    );
    expect(saved.status).toBe(200);
    const other = await addGuest({ name: '見本 二郎', phoneE164: null });
    for (const { id } of [registered, edited]) {
      await change(id, { guestPhoneE164: RIGHT });
      await change(id, { guestId: other.id });
    }
    expect(await contactsOf(registered.guestId)).toEqual([
      CALLER.guestPhoneE164,
      null,
    ]);
    expect(await contactsOf(edited.guestId)).toEqual(['+819000000003', null]);
  });

  describe('顧客を統合した後', () => {
    /** 予約から連絡先とアレルギーが加わった顧客を、別の顧客に統合する */
    const mergeInto = async () => {
      const { id, guestId } = await chooseBlank({}, { guestEmail: EMAIL });
      const main = await addGuest({ name: '見本 一朗', phoneE164: null });
      const merged = await store.manager.call<GuestDetail>(
        'post',
        store.path(`/guests/${main.id}/merge`),
        { otherGuestId: guestId },
      );
      expect(await shown(main.id)).toEqual([
        [CALLER.guestPhoneE164],
        [EMAIL],
        ['えび'],
      ]);
      return { id, mainId: main.id, lockNo: merged.data.lockNo };
    };
    const shown = async (id: string) => {
      const { data } = await store.manager.call<GuestContact>(
        'post',
        store.path(`/guests/${id}/contact`),
      );
      const { allergies } = (await detail(id)).data;
      const rows = [data, ...data.others];
      const phones = new Set(rows.flatMap((row) => row.phoneE164 ?? []));
      const emails = new Set(rows.flatMap((row) => row.email ?? []));
      return [[...phones], [...emails], allergies];
    };

    it('予約の訂正に合わせて、残した顧客に表示する連絡先を更新する', async () => {
      const { id, mainId } = await mergeInto();
      await change(id, { guestEmail: null });
      expect(await shown(mainId)).toEqual([
        [CALLER.guestPhoneE164],
        [],
        ['えび'],
      ]);
      await change(id, { guestPhoneE164: null });
      expect(await shown(mainId)).toEqual([[], [], ['えび']]);
    });

    it('予約を別の顧客へ付け替えると、残した顧客から外す', async () => {
      const { id, mainId } = await mergeInto();
      const other = await addGuest({ name: '見本 二郎', phoneE164: null });
      await change(id, { guestId: other.id });
      expect(await shown(mainId)).toEqual([[], [], []]);
    });

    it('店舗が残した顧客で保存した連絡先とアレルギーは、変えない', async () => {
      const { id, mainId, lockNo } = await mergeInto();
      const saved = await store.manager.call(
        'patch',
        store.path(`/guests/${mainId}`),
        {
          lockNo,
          phoneE164: CALLER.guestPhoneE164,
          email: EMAIL,
          allergies: ['えび'],
        },
      );
      expect(saved.status).toBe(200);
      const other = await addGuest({ name: '見本 二郎', phoneE164: null });
      await change(id, { guestPhoneE164: RIGHT });
      await change(id, { guestId: other.id });
      expect(await shown(mainId)).toEqual([
        [CALLER.guestPhoneE164],
        [EMAIL],
        ['えび'],
      ]);
    });
  });

  it('登録の記録に連絡先の欄が無い顧客の連絡先は、変えない', async () => {
    const { id, guestId } = await chooseBlank();
    const row = await api.db.guests.findUniqueOrThrow({
      where: { id: guestId },
    });
    await api.db.audit_logs.create({
      data: {
        organization_id: row.organization_id,
        store_id: store.storeId,
        actor_kind: 'staff',
        action: 'guest.created',
        target_type: 'guest',
        target_id: guestId,
        detail: { filled: [] },
      },
    });
    await change(id, { guestPhoneE164: RIGHT });
    expect(await contactsOf(guestId)).toEqual([CALLER.guestPhoneE164, null]);
  });

  it('ほかの予約にも同じ番号がある間は残し、最後の予約を訂正すると更新する', async () => {
    const { id, guestId } = await chooseBlank();
    const second = await book({ startMs: store.at(20), details: CALLER });
    await change(second, { guestId });
    await change(id, { guestPhoneE164: RIGHT });
    expect(await contactsOf(guestId)).toEqual([CALLER.guestPhoneE164, null]);
    await change(second, { guestPhoneE164: RIGHT });
    expect(await contactsOf(guestId)).toEqual([RIGHT, null]);
  });
});

describe('一覧と検索', () => {
  it('読み・異体字・下 4 桁・まとめた人の名前で見つかる', async () => {
    const guest = await addGuest({
      name: '髙橋 さくら',
      nameKana: 'タカハシ サクラ',
      company: '見本商事',
    });
    await addGuest({ name: '別の人', phoneE164: '+819033334444' });
    for (const q of [
      '高橋',
      'たかはし',
      'ﾀｶﾊｼｻｸﾗ',
      '2222',
      '090-1111-2222',
      '見本',
    ]) {
      const { data } = await list(`?q=${encodeURIComponent(q)}`);
      expect([q, data.items.map(({ id }) => id)]).toEqual([q, [guest.id]]);
    }
    expect((await list('?q=100%25')).data.items).toEqual([]);
  });

  it('続きを取っても、同じ人が 2 回出ない。人数は 1 ページ目で返る', async () => {
    for (let i = 0; i < 5; i++) {
      await addGuest({ name: `客 ${i}`, phoneE164: `+8190555500${i}0` });
    }
    for (const sort of ['last_visit', 'visits', 'name', 'created']) {
      const seen: string[] = [];
      let cursor: string | null = '';
      let pages = 0;
      while (cursor !== null) {
        const query = `?limit=2&sort=${sort}${cursor ? `&cursor=${cursor}` : ''}`;
        const { data }: { data: GuestList } = await list(query);
        if (!cursor) expect(data.total).toBe(5);
        seen.push(...data.items.map(({ id }) => id));
        cursor = data.nextCursor;
        pages += 1;
      }
      expect([sort, new Set(seen).size, seen.length, pages]).toEqual([
        sort,
        5,
        5,
        3,
      ]);
    }
  });

  it('絞り込みは、一覧に出る印と同じ人を返す', async () => {
    const today = new Date(Date.now() + 9 * 3600_000)
      .toISOString()
      .slice(5, 10);
    const allergic = await addGuest({ allergies: ['卵'] });
    const vip = await addGuest({
      phoneE164: '+819011112223',
      isVip: true,
      birthday: `1980-${today}`,
      tags: ['接待'],
    });
    const lapsed = await addGuest({ phoneE164: '+819011112224' });
    await api.db.guests.update({
      where: { id: lapsed.id },
      data: {
        imported_visit_count: 8,
        imported_last_visit_on: new Date('2020-01-01'),
      },
    });
    const twin = await addGuest({
      name: '見本 次郎',
      phoneE164: '+819011112224',
    });
    const cases: [string, string[]][] = [
      ['filter=allergy', [allergic.id]],
      ['filter=vip', [vip.id]],
      ['filter=birthday', [vip.id]],
      ['filter=lapsed', [lapsed.id]],
      ['filter=regular', []],
      ['filter=no_show', []],
      ['filter=blocked', []],
      ['filter=duplicate', [lapsed.id, twin.id]],
      [`tag=${encodeURIComponent('接待')}`, [vip.id]],
    ];
    for (const [query, ids] of cases) {
      const { data } = await list(`?${query}`);
      expect([query, data.items.map(({ id }) => id).sort()]).toEqual([
        query,
        ids.sort(),
      ]);
    }
    const { data } = await list('?filter=lapsed');
    expect(data.items[0]).toMatchObject({
      visitCount: 8,
      autoTags: ['lapsed'],
    });
    expect(data.tags).toEqual(['接待']);
  });
});

describe('見る人の権限', () => {
  it('閲覧だけの人には、アレルギー・メモ・お断り・連絡先・使った額を伏せる', async () => {
    const { id } = await addGuest({
      allergies: ['卵'],
      note: '窓側が好き',
      email: 'hanako@example.com',
    });
    const reply = await detail(id, store.viewer.call);
    expect(reply.data).toMatchObject({
      allergies: [],
      note: null,
      spend: null,
      contact: { phoneLast4: '2222', emailMasked: 'h***@example.com' },
      hidden: ['contact', 'sensitive', 'spend'],
    });
    expect(JSON.stringify(reply.body)).not.toMatch(/11112222|hanako|窓側|卵/);
    const refused = [
      await store.viewer.call('post', store.path(`/guests/${id}/contact`)),
      await store.viewer.call('patch', store.path(`/guests/${id}`), {
        lockNo: 0,
        name: 'x',
      }),
      await store.staff.call('put', store.path(`/guests/${id}/block`), {
        isBlocked: true,
        reason: '無断が続いた',
      }),
    ];
    expect(refused.map(({ status }) => status)).toEqual([403, 403, 403]);
    // 伏せた印では絞れない（だれに付いているかが分かってしまう）
    const filtered = await list('?filter=allergy', store.viewer.call);
    expect(filtered.data).toMatchObject({ items: [], total: 0 });
    const byPhone = await list('?q=0901111', store.viewer.call);
    expect(byPhone.data.items).toEqual([]);
  });

  it('連絡先を開くと、だれが見たかが残る（番号は残らない）', async () => {
    const { id } = await addGuest();
    const reply = await store.staff.call(
      'post',
      store.path(`/guests/${id}/contact`),
    );
    expect(reply.data).toMatchObject({ phoneE164: '+819011112222' });
    const logs = await api.db.audit_logs.findMany({
      where: { store_id: store.storeId, action: 'guest.contact_viewed' },
    });
    expect(logs).toHaveLength(1);
    expect(
      JSON.stringify(logs, (_, v) => (typeof v === 'bigint' ? `${v}` : v)),
    ).not.toContain('11112222');
  });

  it('ほかの会社の客は、ID を知っていても見えない・まとめられない', async () => {
    const { id } = await addGuest();
    const other = await createTestStore(api);
    const seen = await other.owner.call('get', other.path(`/guests/${id}`));
    expect([seen.status, seen.code]).toEqual([404, 'GUEST_NOT_FOUND']);
    const mine = randomUUID();
    await other.staff.call('post', other.path('/guests'), {
      id: mine,
      name: '見本',
    });
    const merged = await other.manager.call(
      'post',
      other.path(`/guests/${mine}/merge`),
      { otherGuestId: id },
    );
    expect(merged.status).toBe(404);
    const copied = await other.staff.call('post', other.path('/guests'), {
      id,
      name: '横取り',
    });
    expect(copied.code).toBe('ALREADY_EXISTS');
  });
});

describe('直す・断る', () => {
  it('ほかの人が先に直していたら断る。空にした項目は、まとめた人からも消える', async () => {
    const main = await addGuest({ allergies: ['卵'] });
    const other = await addGuest({
      name: '見本 太朗',
      allergies: ['えび'],
      company: '見本商事',
    });
    const merged = await store.manager.call<GuestDetail>(
      'post',
      store.path(`/guests/${main.id}/merge`),
      { otherGuestId: other.id },
    );
    expect(merged.data).toMatchObject({
      allergies: ['卵', 'えび'],
      company: '見本商事',
    });
    const patch = (body: object) =>
      store.staff.call<GuestDetail>(
        'patch',
        store.path(`/guests/${main.id}`),
        body,
      );
    const stale = await patch({ lockNo: 0, name: '古い画面' });
    expect([stale.status, stale.code]).toEqual([409, 'EDITED_BY_OTHERS']);
    const saved = await patch({
      lockNo: merged.data.lockNo,
      allergies: ['卵'],
      company: null,
    });
    expect(saved.data).toMatchObject({ allergies: ['卵'], company: null });
  });

  it('断る印には理由が要り、店長だけが付け外しできる', async () => {
    const { id } = await addGuest();
    const block = (body: object) =>
      store.manager.call<GuestDetail>(
        'put',
        store.path(`/guests/${id}/block`),
        body,
      );
    expect((await block({ isBlocked: true })).status).toBe(400);
    const blocked = await block({ isBlocked: true, reason: '無断が続いた' });
    expect(blocked.data).toMatchObject({
      isBlocked: true,
      blockedReason: '無断が続いた',
    });
    expect((await list('?filter=blocked')).data.items).toHaveLength(1);
    const cleared = await block({ isBlocked: false });
    expect(cleared.data).toMatchObject({
      isBlocked: false,
      blockedReason: null,
    });
  });
});

describe('まとめる・分ける', () => {
  it('まとめると来店が合わさり、分けると何も失わずに戻る', async () => {
    const first = await book();
    const second = await book({
      startMs: store.at(20),
      details: {
        guestName: '山田 はなこ',
        guestPhoneE164: '+819099998888',
        allergies: ['かに'],
      },
    });
    for (const id of [first, second]) {
      await makePast(id);
      await move(id, 'seat');
      await move(id, 'leave');
    }
    const [main, other] = [(await guestOf(first))!, (await guestOf(second))!];
    const before = (await detail(other)).data;
    const change = (name: 'merge' | 'split') =>
      store.manager.call<GuestDetail>(
        'post',
        store.path(`/guests/${main}/${name}`),
        { otherGuestId: other },
      );
    const merged = await change('merge');
    expect(merged.data).toMatchObject({
      id: main,
      visitCount: 2,
      allergies: ['かに'],
      merged: [{ id: other, name: '山田 はなこ', phoneLast4: '8888' }],
    });
    expect((await detail(other)).data.id).toBe(main);
    expect((await list()).data.total).toBe(1);
    const visits = await store.manager.call<GuestVisits>(
      'get',
      store.path(`/guests/${main}/visits`),
    );
    expect(visits.data.items.map((visit) => visit.reservationId)).toEqual([
      second,
      first,
    ]);
    // まとめた後に、まとめた人の番号で予約が入っても、同じ人の来店になる
    await book({
      startMs: store.at(17),
      details: { guestName: '山田 はなこ', guestPhoneE164: '+819099998888' },
    });
    expect((await list()).data.total).toBe(1);

    const split = await change('split');
    expect(split.data).toMatchObject({
      visitCount: 1,
      allergies: [],
      merged: [],
    });
    const { lockNo: _a, ...restored } = (await detail(other)).data;
    const { lockNo: _b, ...original } = before;
    expect(restored).toEqual(original);
  });

  it('逆向きに同時にまとめても、指し合わない', async () => {
    const [a, b] = [await addGuest(), await addGuest({ name: '見本 太朗' })];
    const merge = (into: string, otherGuestId: string) =>
      store.manager.call('post', store.path(`/guests/${into}/merge`), {
        otherGuestId,
      });
    const replies = await Promise.all([merge(a.id, b.id), merge(b.id, a.id)]);
    expect(replies.every(({ status }) => status < 500)).toBe(true);
    const rows = await api.db.guests.findMany({
      where: { id: { in: [a.id, b.id] } },
    });
    expect(rows.filter((row) => row.merged_into_id === null)).toHaveLength(1);
  });
});

describe('ほかの店の来店', () => {
  it('同じ会社の別の店の来店は、日付と人数と店の名前だけ', async () => {
    const id = await book({
      details: {
        guestName: '山田 花子',
        guestPhoneE164: '+819000000000',
        staffNote: '個室の希望',
        guestRequest: '誕生日',
      },
    });
    const guestId = (await guestOf(id))!;
    const branch = randomUUID();
    await api.db.stores.create({
      data: {
        id: branch,
        organization_id: store.organizationId,
        display_name: '二号店',
        store_settings: { create: {} },
        store_sync: { create: {} },
      },
    });
    const { data, body } = await store.manager.call<GuestVisits>(
      'get',
      `/v1/business/stores/${branch}/guests/${guestId}/visits`,
    );
    expect(data.items).toMatchObject([
      { storeName: 'テスト食堂', partySize: 2, serviceDate: DATE, bill: null },
    ]);
    expect(JSON.stringify(body)).not.toMatch(/個室|誕生日/);
  });
});

describe('客の情報を消す', () => {
  it('予約・履歴・送った記録・通話からも消え、売上の記録は残る', async () => {
    const secret = {
      guestName: '秘密 花子',
      guestPhoneE164: '+819012123434',
      guestEmail: 'secret@example.com',
      guestRequest: '秘密の要望',
      allergies: ['秘密の卵'],
      occasion: '秘密の記念日',
      staffNote: '秘密のメモ',
      answers: { q: '秘密の答え' },
    };
    const id = await book({ details: secret });
    const guestId = (await guestOf(id))!;
    await act({
      type: 'reservation.update',
      id,
      changes: { staffNote: '秘密のメモ 2', partySize: 3 },
    });
    await api.db.messages.create({
      data: {
        store_id: store.storeId,
        reservation_id: id,
        kind: 'confirmed',
        channel: 'email',
        recipient_masked: 's***@example.com',
        body: '秘密 花子 様',
        status: 'sent',
      },
    });
    const callId = randomUUID();
    await api.db.calls.create({
      data: {
        id: callId,
        store_id: store.storeId,
        channel: 'phone',
        mode: 'rule',
        reservation_id: id,
        summary: '秘密の要約',
        caller_e164: '+819012123434',
        turns: { create: { seq: 1, speaker: 'caller', text: '秘密です' } },
      },
    });
    const erase = (confirmName: string, call = store.owner.call) =>
      call('post', store.path(`/guests/${guestId}/erase`), { confirmName });
    expect((await erase('秘密 花子', store.manager.call)).status).toBe(403);
    await passSecondFactor(api, store.owner);
    expect((await erase('違う名前')).code).toBe('GUEST_NAME_MISMATCH');
    expect((await erase('秘密 花子')).code).toBe('GUEST_HAS_UPCOMING');
    await makePast(id);
    await move(id, 'seat');
    await move(id, 'leave', 5000);

    const done = await erase('秘密花子');
    expect(done.data).toEqual({ reservations: 1, messages: 1 });

    // どの表にも残っていないことを、列を挙げずに丸ごと見て確かめる
    for (const table of [
      'booking.reservations',
      'booking.reservation_events',
      'booking.guests',
      'booking.messages',
      'booking.inbox_items',
      'booking.outbox',
      'booking.client_mutations',
      'voice.calls',
      'voice.turns',
      'business.audit_logs',
    ]) {
      const rows = await api.db.$queryRawUnsafe<{ text: string }[]>(
        `SELECT t::text AS text FROM ${table} t WHERE t::text ~ '秘密|12123434|secret@'`,
      );
      expect([table, rows]).toEqual([table, []]);
    }
    const state = await store.readLedger(YESTERDAY);
    const reservation = state.reservations[id];
    expect(reservation).toMatchObject({
      partySize: 3,
      billAmount: 5000,
      status: 'left',
    });
    for (const field of PERSONAL_FIELDS) {
      const value = reservation[field];
      expect([
        field,
        value === null || Object.keys(value).length === 0,
      ]).toEqual([field, true]);
    }
    expect((await detail(guestId)).status).toBe(404);
    const guest = await api.db.guests.findUniqueOrThrow({
      where: { id: guestId },
    });
    expect(guest).toMatchObject({ name: ERASED_NAME, phone_e164: null });
    expect((await list()).data.items).toEqual([]);
  });
});

describe('同じ人の可能性', () => {
  const duplicates = () =>
    store.staff.call<GuestDuplicates>('get', store.path('/guests/duplicates'));

  it('電話・メール・名前で組にし、統合すると一覧から消える', async () => {
    const a = await addGuest({ name: '見本 花子' });
    const b = await addGuest({ name: '見本花子', email: 'hana@example.com' });
    const c = await addGuest({
      name: '見本 花子',
      phoneE164: null,
      email: 'HANA@example.com',
    });
    // 同じ番号でも名前が違う（家族）・名前だけが同じ
    const family = await addGuest({ name: '見本 次郎' });
    const alone = [
      await addGuest({ name: '試験 一郎', phoneE164: '+819033334444' }),
      await addGuest({ name: '試験 一郎', phoneE164: null }),
    ];
    const { data } = await duplicates();
    expect(data.total).toBe(3);
    const ids = data.items.map(({ guests }) =>
      guests.map(({ id }) => id).sort(),
    );
    expect(ids[0]).toEqual([a.id, b.id, c.id].sort());
    expect(data.items[0]).toMatchObject({
      reason: 'phone',
      certainty: 'likely',
    });
    expect(data.items[1]).toMatchObject({
      reason: 'phone',
      certainty: 'possible',
    });
    expect(ids[1]).toContain(family.id);
    expect(ids[2]).toEqual(alone.map(({ id }) => id).sort());
    // 連絡先は伏せたまま返す
    expect(JSON.stringify(data)).not.toMatch(/11112222|hana@/i);

    for (const other of [b, c]) {
      const merged = await store.manager.call(
        'post',
        store.path(`/guests/${a.id}/merge`),
        { otherGuestId: other.id },
      );
      expect(merged.status).toBeLessThan(300);
    }
    const after = (await duplicates()).data;
    expect(after.items.map(({ certainty }) => certainty)).toEqual([
      'possible',
      'possible',
    ]);
  });

  it('ほかの会社の客とは組にしない', async () => {
    await addGuest();
    const other = await createTestStore(api, {});
    await other.staff.call('post', other.path('/guests'), {
      id: randomUUID(),
      name: '見本 太郎',
      phoneE164: '+819011112222',
    });
    expect((await duplicates()).data).toEqual({ items: [], total: 0 });
  });
});

describe('お知らせの同意', () => {
  const marketing = (id: string, isGranted: boolean) =>
    store.staff.call<GuestDetail>(
      'put',
      store.path(`/guests/${id}/marketing`),
      {
        isGranted,
        via: 'phone',
      },
    );

  it('同意と停止を、受けた手段と一緒に残す。同じ値なら記録を増やさない', async () => {
    const { id } = await addGuest();
    expect((await marketing(id, true)).data).toMatchObject({
      marketingOptIn: true,
      marketingChangedMs: expect.any(Number),
    });
    await marketing(id, true);
    expect((await marketing(id, false)).data.marketingOptIn).toBe(false);
    const rows = await api.db.guest_consents.findMany({
      where: { guest_id: id },
      orderBy: { created_at: 'asc' },
    });
    expect(rows.map((row) => [row.kind, row.is_granted, row.channel])).toEqual([
      ['marketing', true, 'staff_phone'],
      ['marketing', false, 'staff_phone'],
    ]);
  });

  it('予約のときの同意は、客が分かった時点で付く。統合では新しい申し出が勝つ', async () => {
    const command = store.newReservation({
      details: { guestName: '見本 花子', guestPhoneE164: '+819011112222' },
    });
    await store.staff.call(
      'post',
      store.path('/mutations'),
      store.mutation(command),
    );
    await api.db.guest_consents.create({
      data: {
        store_id: store.storeId,
        reservation_id: command.id,
        kind: 'marketing',
        version: '1',
        is_granted: true,
        channel: 'web',
      },
    });
    await settle();
    const guestId = (await guestOf(command.id))!;
    expect((await detail(guestId)).data.marketingOptIn).toBe(true);

    const other = await addGuest({ name: '見本 花子', phoneE164: null });
    await marketing(other.id, true);
    await marketing(other.id, false);
    await store.manager.call('post', store.path(`/guests/${guestId}/merge`), {
      otherGuestId: other.id,
    });
    expect((await detail(guestId)).data.marketingOptIn).toBe(false);
  });
});

describe('削除の依頼と保存の期限', () => {
  const requests = () =>
    api.db.inbox_items.findMany({
      where: { store_id: store.storeId, kind: 'correction' },
    });
  const request = (
    id: string,
    method: 'put' | 'delete',
    call = store.staff.call,
  ) =>
    call<GuestDetail>(
      method,
      store.path(`/guests/${id}/erase-request`),
      method === 'put' ? { via: 'phone' } : undefined,
    );

  it('依頼は受付箱に 1 件だけ残り、名前を含まない。消すと対応済みになる', async () => {
    const { id } = await addGuest({ name: '秘密 花子' });
    const { data } = await request(id, 'put');
    const { eraseRequest } = data;
    expect(eraseRequest).toMatchObject({ via: 'phone' });
    expect(eraseRequest!.dueMs - eraseRequest!.receivedMs).toBe(
      14 * 86_400_000,
    );
    await request(id, 'put', store.manager.call);
    const [item, ...rest] = await requests();
    expect(rest).toEqual([]);
    expect(item).toMatchObject({
      status: 'open',
      payload: { code: 'guest_erase_requested', guestId: id },
    });
    expect(JSON.stringify(item.payload)).not.toContain('秘密');

    await passSecondFactor(api, store.owner);
    const erased = await store.owner.call(
      'post',
      store.path(`/guests/${id}/erase`),
      { confirmName: '秘密 花子' },
    );
    expect(erased.status).toBeLessThan(300);
    expect((await requests())[0].status).toBe('done');
  });

  it('取り下げられるのは、削除の権限がある人だけ', async () => {
    const { id } = await addGuest();
    await request(id, 'put');
    expect((await request(id, 'delete')).status).toBe(403);
    await passSecondFactor(api, store.owner);
    const { data } = await request(id, 'delete', store.owner.call);
    expect(data.eraseRequest).toBeNull();
    expect((await requests())[0].status).toBe('done');
  });

  it('保存期間を過ぎた客だけが消え、先の予約がある客・新しい客は残る', async () => {
    const old = await addGuest({ name: '古い 客' });
    const fresh = await addGuest({
      name: '新しい 客',
      phoneE164: '+819022223333',
    });
    const id = await book({
      details: { guestName: '予約 あり', guestPhoneE164: '+819044445555' },
    });
    const booked = (await guestOf(id))!;
    // 名前だけの古い予約（顧客に結び付いていない）
    const walked = await book({ details: { guestName: '名前 だけ' } });
    const organization = await api.db.stores.findUniqueOrThrow({
      where: { id: store.storeId },
      select: { organization_id: true },
    });
    const where = { id: organization.organization_id };
    await api.db.guests.updateMany({
      where: { id: { in: [old.id, booked] } },
      data: { created_at: new Date('2020-01-01T00:00:00Z') },
    });
    await api.db.reservations.update({
      where: { id: walked },
      data: {
        start_at: new Date('2020-02-01T09:00:00Z'),
        end_at: new Date('2020-02-01T11:00:00Z'),
        service_date: new Date('2020-02-01'),
        status: 'left',
      },
    });
    const sweep = () => api.get(GuestRetentionService).sweep();

    // 期限を設けていない会社では、何も消えない
    await api.db.organizations.update({
      where,
      data: { guest_retention_months: null },
    });
    await sweep();
    expect((await detail(old.id)).data.retainUntilMs).toBeNull();

    await api.db.organizations.update({
      where,
      data: { guest_retention_months: 12 },
    });
    expect((await detail(old.id)).data.retainUntilMs).toBe(
      Date.UTC(2021, 0, 1),
    );
    await sweep();
    expect((await detail(old.id)).status).toBe(404);
    expect((await detail(fresh.id)).data.name).toBe('新しい 客');
    expect((await detail(booked)).data.name).toBe('予約 あり');
    expect(
      await api.db.reservations.findUniqueOrThrow({
        where: { id: walked },
        select: { guest_name: true, status: true, party_size: true },
      }),
    ).toMatchObject({ guest_name: null, status: 'left' });
    const [log] = await api.db.audit_logs.findMany({
      where: {
        organization_id: where.id,
        action: 'guest.retention_erased',
      },
    });
    expect(log).toMatchObject({
      actor_kind: 'system',
      detail: { guests: 1, bookings: 1 },
    });
  });
});

describe('お知らせの一斉送信（下書きと人数）', () => {
  const root = '/messages/broadcasts';
  const count = (query: string, target = store) =>
    target.manager.call<BroadcastCount>(
      'get',
      target.path(`${root}/audience?${query}`),
    );

  it('送信先を 1 人 1 つに数え、同意の無い人・停止した人・連絡先の無い人には送らない', async () => {
    const add = (name: string, email: string | null, extra: object = {}) =>
      addGuest({ name, email, phoneE164: null, ...extra });
    const consent = (id: string, isGranted: boolean) =>
      store.staff.call('put', store.path(`/guests/${id}/marketing`), {
        isGranted,
        via: 'in_store',
      });
    const [a, b, stopped, noMail, blocked] = [
      await add('見本 花子', 'a@example.com', { tags: ['ワイン好き'] }),
      await add('見本 太郎', 'A@example.com'),
      await add('停止 一郎', 'c@example.com'),
      await add('宛先 なし', null, { tags: ['ワイン好き'] }),
      await add('受付 停止', 'd@example.com'),
    ];
    await add('同意 なし', 'e@example.com');
    for (const { id } of [a, b, stopped, noMail, blocked]) {
      await consent(id, true);
    }
    await consent(stopped.id, false);
    await store.manager.call('put', store.path(`/guests/${blocked.id}/block`), {
      isBlocked: true,
      reason: '試験',
    });
    expect((await count('audience=all')).data).toEqual({
      matched: 6,
      reachable: 1,
      sameEmail: 1,
      noConsent: 1,
      stopped: 1,
      noEmail: 1,
      blocked: 1,
    });
    expect(
      (await count(`audience=tag&tag=${encodeURIComponent('ワイン好き')}`))
        .data,
    ).toMatchObject({ matched: 2, reachable: 1, noEmail: 1 });
    expect((await count('audience=regular')).data.matched).toBe(0);
    expect((await count('audience=birthday')).data.matched).toBe(0);
    expect((await count('audience=lapsed')).data.matched).toBe(0);
    expect((await count('audience=tag')).status).toBe(400);
  });

  it('下書きは直せて消せる。送信履歴には出ず、ほかの店舗からは触れない', async () => {
    const id = randomUUID();
    const save = (
      target: TestStore,
      body: object,
      call = target.manager.call,
    ) =>
      call<BroadcastDraft>('put', target.path(`${root}/${id}`), {
        audience: 'all',
        subject: '新しいコースのご案内',
        body: '本文です',
        ...body,
      });
    expect((await save(store, {}, store.staff.call)).status).toBe(403);
    // 最初の保存が再送などで同時に届いても、1 件だけ登録し、どちらも成功とする
    const first = await Promise.all([1, 2, 3, 4].map(() => save(store, {})));
    expect(first.map(({ status }) => status)).toEqual([200, 200, 200, 200]);
    expect(first[0].data).toMatchObject({ id, audience: 'all' });
    expect(
      (await save(store, { audience: 'tag', tag: 'ワイン好き' })).data,
    ).toMatchObject({ audience: 'tag', tag: 'ワイン好き' });
    const { data } = await store.manager.call<BroadcastList>(
      'get',
      store.path(root),
    );
    expect(data.items.map((item) => item.id)).toEqual([id]);
    expect(data).toMatchObject({ isSendable: false, isStoreOnly: false });
    expect(data.footer).toContain('配信の停止');

    const log = await store.manager.call<MessageList>(
      'get',
      store.path('/messages'),
    );
    expect(log.data.items).toEqual([]);

    const other = await createTestStore(api, {});
    expect((await save(other, {})).status).toBe(404);
    await other.manager.call('delete', other.path(`${root}/${id}`));
    expect(await api.db.messages.count({ where: { id } })).toBe(1);
    await store.manager.call('delete', store.path(`${root}/${id}`));
    expect(await api.db.messages.count({ where: { id } })).toBe(0);
  });
});

describe('練習用の店の顧客', () => {
  it('予約を入れた店では、顧客と来店の回数がそろう。入れ直しても人は増えない', async () => {
    const practice = await createTestStore(api, { isDemo: true });
    const refresh = async () => {
      const days = await api
        .get(PracticeStore)
        .prepare(api.db as never, practice.storeId);
      await api
        .get(BusinessTransaction)
        .run(
          (tx) => api.get(PracticeStore).replace(tx, practice.storeId, days),
          { timeoutMs: 30_000 },
        );
      expect(await api.get(GuestLinkerService).linkPractice()).toMatchObject({
        failed: 0,
      });
      await settle();
    };
    await refresh();
    const { data } = await practice.manager.call<GuestList>(
      'get',
      practice.path('/guests?sort=visits'),
    );
    expect(data.total).toBeGreaterThan(5);
    expect(data.items[0].visitCount).toBeGreaterThan(0);
    const unlinked = await api.db.reservations.count({
      where: {
        store_id: practice.storeId,
        guest_id: null,
        guest_phone_e164: { not: null },
        guest_name: { not: null },
      },
    });
    expect(unlinked).toBe(0);
    await refresh();
    const again = await practice.manager.call<GuestList>(
      'get',
      practice.path('/guests'),
    );
    expect(again.data.total).toBe(data.total);
  });
});
