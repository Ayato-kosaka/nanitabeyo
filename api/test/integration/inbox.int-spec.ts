import { randomUUID } from 'node:crypto';
import type { InboxList, InboxReservation } from '@shared/contracts/inbox';
import type {
  LedgerCommand,
  ReservationChanges,
} from '@shared/domain/ledger/commands';
import { mergedReason } from '@shared/domain/ledger/merged';
import { addDays } from '@shared/domain/serviceDate';
import { LedgerWriter, OutboxDispatcher } from '../../src/core/ledger';
import { startTestApi, type TestApi } from './support/api';
import { createTestStore, DATE, type TestStore } from './support/store';

let api: TestApi;
let store: TestStore;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
beforeEach(async () => {
  store = await createTestStore(api, { tables: 12 });
});

const PHONE = '+819011112222';
const list = async (query = '', call = store.manager.call) =>
  (await call<InboxList>('get', store.path(`/inbox${query}`))).data;
const submit = async (
  command: Parameters<TestStore['mutation']>[0],
  serviceDate = DATE,
) => {
  const body = store.mutation(command, { serviceDate });
  const reply = await store.manager.call(
    'post',
    store.path('/mutations'),
    body,
  );
  expect(reply.data.results[0].reason).toBeNull();
  return body.mutations[0].mutationId;
};
/** 同じ電話の予約を 2 件。受信箱に «二重かもしれません» が 1 件入る */
async function bookTwice() {
  const first = store.newReservation({
    details: { guestName: '山田 花子', guestPhoneE164: PHONE },
  });
  const second = store.newReservation({
    startMs: store.at(19),
    details: {
      guestName: '山田',
      guestPhoneE164: PHONE,
      allergies: ['えび'],
      guestRequest: '窓側',
    },
  });
  await submit(first);
  // 店の人が入れるときは、その場で気づける。受信箱に出るのは外から入ったとき
  const result = await api.get(LedgerWriter).write({
    storeId: store.storeId,
    mutationId: randomUUID(),
    serviceDate: DATE,
    command: { ...second, source: 'store_page' },
    channel: 'web',
    actor: { kind: 'guest', userId: null },
  });
  expect(result.reason).toBeNull();
  const { items } = await list('?kind=duplicate');
  return { first, second, item: items[0] };
}

/** 受付管理に表示している、重複の 2 件 */
async function shownOf(itemId: string): Promise<InboxReservation[]> {
  const { items } = await list('?kind=duplicate');
  const entry = items.find(({ id }) => id === itemId);
  return entry ? [entry.reservation!, ...entry.others] : [];
}
/** «統合する» を押したときに、画面が送る内容 */
function mergeBody(shown: readonly InboxReservation[], keepId: string) {
  const keep = shown.find(({ id }) => id === keepId)!;
  const drop = shown.find(({ id }) => id !== keepId)!;
  return {
    keepId,
    keepLockNo: keep.lockNo,
    dropId: drop.id,
    dropLockNo: drop.lockNo,
    requestId: randomUUID(),
  };
}

describe('受信箱', () => {
  it('予約の要約と相手が付き、権限の無い人には連絡先と要望を伏せる', async () => {
    const { first, second } = await bookTwice();
    const { items, openCounts } = await list();
    expect(openCounts).toMatchObject({ duplicate: 1 });
    expect(items[0]).toMatchObject({
      kind: 'duplicate',
      status: 'open',
      assignee: null,
      reservation: {
        id: second.id,
        serviceDate: DATE,
        guestName: '山田',
        guestPhoneE164: PHONE,
        allergies: ['えび'],
        tables: [expect.stringMatching(/^T\d+$/)],
      },
      others: [{ id: first.id, guestName: '山田 花子' }],
    });
    const { items: seen } = await list('', store.viewer.call);
    expect(seen[0].reservation).toMatchObject({
      guestName: '山田',
      guestPhoneE164: null,
      guestRequest: null,
      allergies: [],
    });
    const other = await createTestStore(api);
    expect((await other.owner.call('get', store.path('/inbox'))).status).toBe(
      404,
    );
  });

  it('見たものは «済み» へ移り、だれが見たかが残る', async () => {
    const { item } = await bookTwice();
    await submit({ type: 'inbox.resolve', id: item.id });
    expect((await list()).items.map(({ id }) => id)).not.toContain(item.id);
    const { items } = await list('?status=done');
    expect(items).toMatchObject([{ id: item.id, handledName: 'managerの人' }]);
  });

  it('続きを読むと、抜けも重なりも無い', async () => {
    for (let i = 0; i < 5; i++) await bookTwice();
    const seen: string[] = [];
    for (let cursor = ''; ; ) {
      const page = await list(`?limit=2${cursor && `&cursor=${cursor}`}`);
      seen.push(...page.items.map(({ id }) => id));
      if (!page.nextCursor) break;
      cursor = page.nextCursor;
    }
    const total = Object.values((await list()).openCounts);
    expect(seen).toHaveLength(total.reduce((sum, count) => sum + count, 0));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('担当を決められる。ほかの店のスタッフ・閲覧だけの人は断る', async () => {
    const { item } = await bookTwice();
    const path = store.path(`/inbox/${item.id}/assignee`);
    const staffId = store.device.staff.id;
    expect((await store.staff.call('put', path, { staffId })).status).toBe(204);
    expect((await list(`?assigneeStaffId=${staffId}`)).items).toMatchObject([
      { assignee: { id: staffId, name: 'ホール' } },
    ]);
    const other = await createTestStore(api);
    const refused = [
      await store.staff.call('put', path, { staffId: other.device.staff.id }),
      await store.viewer.call('put', path, { staffId: null }),
    ];
    expect(refused.map(({ status }) => status)).toEqual([404, 403]);
  });

  it('二重の予約を 1 件にすると、情報が残すほうに集まる。押し直しても同じ', async () => {
    const { first, second, item } = await bookTwice();
    const body = mergeBody(await shownOf(item.id), first.id);
    const path = store.path(`/inbox/${item.id}/merge`);
    for (let i = 0; i < 2; i++) {
      expect((await store.staff.call('post', path, body)).status).toBe(204);
    }
    const { reservations, inbox } = await store.readLedger();
    expect(reservations[first.id]).toMatchObject({
      status: 'confirmed',
      guestName: '山田 花子',
      allergies: ['えび'],
      guestRequest: '窓側',
    });
    expect(reservations[second.id]).toMatchObject({
      status: 'cancelled',
      cancelReason: mergedReason(first),
    });
    expect(
      Object.values(inbox).filter(({ status }) => status === 'open'),
    ).toEqual([]);
    // 残した予約の客に «取り消されました» を送らない
    const planned = await api.db.outbox.count({
      where: {
        store_id: store.storeId,
        topic: 'message.sync',
        status: 'pending',
        coalesce_key: second.id,
      },
    });
    expect(planned).toBe(0);
  });

  it('お金の動いた予約・来店した予約は、まとめずに断る', async () => {
    const { first, second, item } = await bookTwice();
    const shown = await shownOf(item.id);
    const merge = () =>
      store.staff.call(
        'post',
        store.path(`/inbox/${item.id}/merge`),
        mergeBody(shown, first.id),
      );
    await api.db
      .$executeRaw`UPDATE booking.reservations SET payment_status = 'card_saved' WHERE id = ${second.id}::uuid`;
    expect((await merge()).code).toBe('RESERVATION_NOT_MERGEABLE');
    await api.db
      .$executeRaw`UPDATE booking.reservations SET payment_status = 'none', status = 'no_show' WHERE id = ${second.id}::uuid`;
    expect((await merge()).code).toBe('RESERVATION_NOT_MERGEABLE');
  });
});

// #2393 まとめる処理が予約を読んでから書き込むまでの間に、担当者が同じ予約を保存する
describe('予約をまとめる途中で、店舗が予約を変更する', () => {
  afterEach(() => jest.restoreAllMocks());
  /** まとめる処理が予約に書き込む直前。キャンセルの直前だけを選ぶときは `CANCEL` */
  const WRITE = ['reservation.update', 'reservation.action'];
  const CANCEL = ['reservation.action'];
  /** まとめる処理が `types` のどれかの操作を書き込む直前に、1 回だけ `work` を行う */
  const before = (types: readonly string[], work: () => Promise<unknown>) => {
    const writer = api.get(LedgerWriter);
    const write = writer.write.bind(writer);
    let isDone = false;
    jest.spyOn(writer, 'write').mockImplementation(async (input) => {
      if (!isDone && types.includes(input.command.type)) {
        isDone = true;
        await work();
      }
      return write(input);
    });
    return () => isDone;
  };
  const merge = async () => {
    const { first, second, item } = await bookTwice();
    // 顧客の自動の結び付けが終わるまで待つ。同じ DB を使うほかの試験が先に受け取ると、drain はその終わりを待たない
    for (;;) {
      await api.get(OutboxDispatcher).drain();
      const { reservations } = await store.readLedger();
      if ([first, second].every(({ id }) => reservations[id].guestId)) break;
      await new Promise((done) => setTimeout(done, 20));
    }
    let body = mergeBody(await shownOf(item.id), first.id);
    const reload = async () => {
      const shown = await shownOf(item.id);
      const { requestId } = body;
      if (shown.length > 0) {
        body = { ...mergeBody(shown, first.id), requestId };
      }
    };
    const send = async () => {
      const path = store.path(`/inbox/${item.id}/merge`);
      const reply = await store.staff.call('post', path, body);
      // 画面は、断られた後に読み直した内容で送り直す
      await reload();
      return reply;
    };
    return { first, second, item, send, reload };
  };
  const edit = (id: string, changes: ReservationChanges) =>
    submit({ type: 'reservation.update', id, changes });
  const openIds = async () => (await list()).items.map(({ id }) => id);

  it('残す予約を店舗が先に保存したら、まとめずに確認を求める。確認した後の送り直しでは、店舗の内容に足してまとめる', async () => {
    const { first, second, item, send } = await merge();
    const isMixed = before(WRITE, () =>
      edit(first.id, { guestRequest: '個室を希望', allergies: ['そば'] }),
    );
    const refused = await send();
    expect(isMixed()).toBe(true);
    expect([refused.status, refused.code]).toEqual([409, 'EDITED_BY_OTHERS']);
    const { reservations } = await store.readLedger();
    expect(reservations[first.id]).toMatchObject({
      guestRequest: '個室を希望',
      allergies: ['そば'],
    });
    expect(reservations[second.id].status).toBe('confirmed');
    expect(await openIds()).toContain(item.id);

    expect((await send()).status).toBe(204);
    const after = await store.readLedger();
    expect(after.reservations[first.id]).toMatchObject({
      guestRequest: '個室を希望\n窓側',
      allergies: ['そば', 'えび'],
    });
    expect(after.reservations[second.id].status).toBe('cancelled');
    expect(await openIds()).not.toContain(item.id);
  });

  const MOMENTS: [string, readonly string[]][] = [
    ['書き込みの直前に', WRITE],
    ['キャンセルの直前に', CANCEL],
  ];
  it.each(MOMENTS)(
    'キャンセルする予約に、%s店舗が加えた内容を失わない',
    async (_, types) => {
      const { first, second, send } = await merge();
      const isMixed = before(types, () =>
        edit(second.id, { allergies: ['えび', 'かに'] }),
      );
      const refused = await send();
      expect(isMixed()).toBe(true);
      expect([refused.status, refused.code]).toEqual([409, 'EDITED_BY_OTHERS']);
      expect((await store.readLedger()).reservations[second.id]).toMatchObject({
        status: 'confirmed',
        allergies: ['えび', 'かに'],
      });
      expect((await send()).status).toBe(204);
      const { reservations } = await store.readLedger();
      expect(reservations[first.id].allergies).toEqual(['えび', 'かに']);
      expect(reservations[second.id].status).toBe('cancelled');
    },
  );

  it.each(MOMENTS)(
    '%s店舗がアレルギーを訂正して断ったときは、残す予約に何も書き足さない。送り直すと、訂正した内容だけを足す',
    async (_, types) => {
      const { first, second, send } = await merge();
      const seen = (await store.readLedger()).reservations[first.id];
      const isMixed = before(types, () =>
        edit(second.id, { allergies: ['かに'] }),
      );
      expect((await send()).code).toBe('EDITED_BY_OTHERS');
      expect(isMixed()).toBe(true);
      const refused = await store.readLedger();
      expect(refused.reservations[first.id]).toEqual(seen);
      expect(refused.reservations[second.id].status).toBe('confirmed');

      expect((await send()).status).toBe(204);
      const { reservations } = await store.readLedger();
      expect(reservations[first.id]).toMatchObject({
        allergies: ['かに'],
        guestRequest: '窓側',
      });
      expect(reservations[second.id].status).toBe('cancelled');
    },
  );

  it('来店日が異なる 2 件も、断ったときは何も書き足さず、送り直すと 1 件にまとめる', async () => {
    const { first, second, send, reload } = await merge();
    const next = addDays(DATE, 1);
    await submit(
      {
        type: 'reservation.update',
        id: second.id,
        changes: { startMs: second.startMs + 24 * 60 * 60_000 },
      },
      next,
    );
    await reload();
    const seen = (await store.readLedger()).reservations[first.id];
    const isMixed = before(CANCEL, () =>
      submit(
        {
          type: 'reservation.update',
          id: second.id,
          changes: { allergies: ['かに'] },
        },
        next,
      ),
    );
    expect((await send()).code).toBe('EDITED_BY_OTHERS');
    expect(isMixed()).toBe(true);
    expect((await store.readLedger()).reservations[first.id]).toEqual(seen);

    expect((await send()).status).toBe(204);
    expect((await store.readLedger()).reservations[first.id]).toMatchObject({
      serviceDate: DATE,
      startMs: first.startMs,
      status: 'confirmed',
      allergies: ['かに'],
      guestRequest: '窓側',
    });
    expect(
      (await store.readLedger(next)).reservations[second.id],
    ).toMatchObject({ status: 'cancelled', cancelReason: mergedReason(first) });
    expect(await openIds()).toEqual([]);
  });

  it.each(
    MOMENTS.flatMap(([moment, types]) =>
      (['キャンセルする', '残す'] as const).map(
        (side) => [moment, side, types] as const,
      ),
    ),
  )(
    '%s店舗が%s予約のコースを変更したら、まとめずに確認を求める',
    async (_, side, types) => {
      const { first, second, send } = await merge();
      const { id: courseId } = await api.db.courses.create({
        data: { store_id: store.storeId, name: '季節のコース' },
      });
      const { id } = side === '残す' ? first : second;
      const choose = (quantity: number) =>
        edit(id, { courses: [{ courseId, quantity }] });
      const isMixed = before(types, () => choose(1));
      const added = await send();
      expect(isMixed()).toBe(true);
      expect([added.status, added.code]).toEqual([409, 'EDITED_BY_OTHERS']);
      jest.restoreAllMocks();
      before(types, () => choose(2));
      expect((await send()).code).toBe('EDITED_BY_OTHERS');
      const refused = await store.readLedger();
      expect(refused.reservations[first.id].allergies).toEqual([]);
      expect(refused.reservations[second.id].status).toBe('confirmed');
      expect(refused.courseLines[id]).toMatchObject([
        { courseId, quantity: 2 },
      ]);

      expect((await send()).status).toBe(204);
      const { reservations } = await store.readLedger();
      expect(reservations[second.id].status).toBe('cancelled');
    },
  );

  it('自動配席が卓を動かしただけなら、そのまままとめる', async () => {
    const { second, send } = await merge();
    const isMixed = before(WRITE, async () => {
      const { seats } = await store.readLedger();
      const moved = await api.get(LedgerWriter).write({
        storeId: store.storeId,
        mutationId: randomUUID(),
        serviceDate: DATE,
        command: {
          type: 'seating.apply_plan',
          moves: [
            {
              reservationId: second.id,
              from: seats[second.id].map(({ tableId }) => tableId),
              to: [store.tableIds[7]],
            },
          ],
        },
        channel: 'staff',
        actor: { kind: 'system', job: 'auto_assign' },
      });
      expect(moved.reason).toBeNull();
    });
    expect((await send()).status).toBe(204);
    expect(isMixed()).toBe(true);
    const { reservations } = await store.readLedger();
    expect(reservations[second.id].status).toBe('cancelled');
  });

  describe('画面に表示した後の変更 (#2405)', () => {
    it.each(['残す', 'キャンセルする'])(
      '%s予約を店舗が変更していたら、まとめずに確認を求める。確認した後は、変更した内容でまとめる',
      async (side) => {
        const { first, second, send } = await merge();
        const { id } = side === '残す' ? first : second;
        await edit(id, { allergies: ['かに'] });
        const refused = await send();
        expect([refused.status, refused.code]).toEqual([
          409,
          'EDITED_BY_OTHERS',
        ]);
        const before = await store.readLedger();
        expect(before.reservations[second.id].status).toBe('confirmed');

        expect((await send()).status).toBe(204);
        const { reservations } = await store.readLedger();
        expect(reservations[first.id].allergies).toEqual(
          side === '残す' ? ['かに', 'えび'] : ['かに'],
        );
        expect(reservations[second.id].status).toBe('cancelled');
      },
    );

    it('自動配席と、顧客の自動の結び付けだけなら、そのまままとめる', async () => {
      const { first, second, send } = await merge();
      const write = (
        command: LedgerCommand,
        job: 'auto_assign' | 'guest_link',
      ) =>
        api.get(LedgerWriter).write({
          storeId: store.storeId,
          mutationId: randomUUID(),
          serviceDate: DATE,
          command,
          channel: 'staff',
          actor: { kind: 'system', job },
        });
      const { seats, reservations: seen } = await store.readLedger();
      const from = seats[second.id].map(({ tableId }) => tableId);
      const moves = [
        { reservationId: second.id, from, to: [store.tableIds[7]] },
      ];
      await write({ type: 'seating.apply_plan', moves }, 'auto_assign');
      await write(
        {
          type: 'reservation.update',
          id: first.id,
          changes: { guestId: null },
        },
        'guest_link',
      );
      const { reservations: moved } = await store.readLedger();
      for (const { id } of [first, second]) {
        expect(moved[id].lockNo).toBeGreaterThan(seen[id].lockNo);
      }
      expect((await send()).status).toBe(204);
    });

    it('別の担当者が先にまとめていたら、成功として扱う', async () => {
      const { first, second, item, send } = await merge();
      const body = mergeBody(await shownOf(item.id), first.id);
      expect((await send()).status).toBe(204);
      const path = store.path(`/inbox/${item.id}/merge`);
      expect((await store.staff.call('post', path, body)).status).toBe(204);
      const { reservations } = await store.readLedger();
      expect(reservations[second.id].status).toBe('cancelled');
    });
  });

  describe('コース (#2405)', () => {
    const newCourse = async (name: string) => {
      const { id } = await api.db.courses.create({
        data: {
          store_id: store.storeId,
          name,
          description: `${name}の内容`,
        },
      });
      return [{ courseId: id, quantity: 2 }];
    };
    const namesOf = async (id: string) =>
      ((await store.readLedger()).courseLines[id] ?? []).map(
        ({ name, quantity }) => `${name} ${quantity}`,
      );

    it('残す予約にコースが無ければ、キャンセルする予約のコースを、予約を受けたときの名前のまま引き継ぐ', async () => {
      const { first, second, item, send } = await merge();
      const courses = await newCourse('季節のコース');
      await edit(second.id, { courses });
      const { startMs, endMs } = (await store.readLedger()).reservations[
        first.id
      ];
      // 予約を受けた後に、コースの名前を変えて公開を終了する
      await api.db.courses.update({
        where: { id: courses[0].courseId },
        data: {
          name: '新しい名前',
          description: '新しい内容',
          is_active: false,
        },
      });
      expect((await send()).code).toBe('EDITED_BY_OTHERS');
      expect((await shownOf(item.id)).map((row) => row.courses)).toEqual([
        ['季節のコース'],
        [],
      ]);
      expect((await send()).status).toBe(204);
      expect(await namesOf(first.id)).toEqual(['季節のコース 2']);
      // 内容の説明も、予約を受けたときのものを引き継ぐ（お客様の予約の確認ページに表示する）
      const [line] = await api.db.reservation_courses.findMany({
        where: { reservation_id: first.id },
      });
      expect(line.content).toBe('季節のコースの内容');
      // 来店の時刻と、受けたときの滞在時間は変えない
      expect((await store.readLedger()).reservations[first.id]).toMatchObject({
        startMs,
        endMs,
        allergies: ['えび'],
      });
    });

    it('両方にコースがあれば、残す予約のコースを使う', async () => {
      const { first, second, item, send } = await merge();
      await edit(first.id, { courses: await newCourse('残すコース') });
      await edit(second.id, { courses: await newCourse('片付けるコース') });
      expect((await send()).code).toBe('EDITED_BY_OTHERS');
      expect((await shownOf(item.id)).map((row) => row.courses)).toEqual([
        ['片付けるコース'],
        ['残すコース'],
      ]);
      expect((await send()).status).toBe(204);
      expect(await namesOf(first.id)).toEqual(['残すコース 2']);
    });
  });

  describe('まとめてキャンセルした予約への変更 (#2405)', () => {
    const COMMANDS: [string, (id: string) => LedgerCommand][] = [
      [
        '内容の変更',
        (id) => ({
          type: 'reservation.update',
          id,
          changes: { allergies: ['そば'] },
          base: { lockNo: 0, values: { allergies: [] } },
        }),
      ],
      [
        '来店日時の変更',
        (id) => ({
          type: 'reservation.update',
          id,
          changes: { startMs: store.at(20) },
        }),
      ],
      [
        '卓の変更',
        (id) => ({
          type: 'seating.assign',
          reservationId: id,
          tableIds: [store.tableIds[7]],
          base: { lockNo: 0 },
        }),
      ],
      [
        'キャンセル',
        (id) => ({
          type: 'reservation.action',
          id,
          action: 'cancel',
          cancelledBy: 'guest',
          base: { lockNo: 0 },
        }),
      ],
    ];
    it.each(COMMANDS)(
      '%sは保存せず、残した予約を案内する',
      async (_, commandOf) => {
        const { first, second, send } = await merge();
        expect((await send()).status).toBe(204);
        const seen = await store.readLedger();
        const reply = await store.staff.call(
          'post',
          store.path('/mutations'),
          store.mutation(commandOf(second.id)),
        );
        expect(reply.data).toMatchObject({
          results: [
            {
              outcome: 'rejected',
              reason: {
                code: 'merged_away',
                details: { reservationIds: [first.id], code: first.code },
              },
            },
          ],
        });
        const after = await store.readLedger();
        expect(after.reservations).toEqual(seen.reservations);
      },
    );

    const undo = (batchId: string, partial = false) =>
      store.staff.call(
        'post',
        store.path('/mutations'),
        store.mutation({ type: 'batch.undo', batchId, partial }),
      );

    it('統合の前に行った変更の「元に戻す」は保存せず、残した予約を案内する', async () => {
      const { first, second, send, reload } = await merge();
      const batchId = await edit(second.id, { allergies: ['えび', 'かに'] });
      await reload();
      expect((await send()).status).toBe(204);
      const seen = await store.readLedger();
      expect((await undo(batchId)).data.results[0]).toMatchObject({
        outcome: 'rejected',
        reason: {
          code: 'merged_away',
          details: { reservationIds: [first.id], code: first.code },
        },
      });
      await undo(batchId, true);
      const after = await store.readLedger();
      expect(after.reservations[second.id].allergies).toEqual(
        seen.reservations[second.id].allergies,
      );
    });

    it('統合した 2 件が互いを残した予約として指しても、変更への応答を返す', async () => {
      const { first, second, item, send } = await merge();
      expect((await send()).status).toBe(204);
      const restored = await submit({
        type: 'reservation.action',
        id: second.id,
        action: 'restore',
      });
      // 受付管理の案内を「対応済み」から戻し、逆の向きに統合する
      await api.db.inbox_items.update({
        where: { id: item.id },
        data: { status: 'open', handled_at: null, handled_name: null },
      });
      const shown = await shownOf(item.id);
      const merged = await store.staff.call(
        'post',
        store.path(`/inbox/${item.id}/merge`),
        mergeBody(shown, second.id),
      );
      expect(merged.status).toBe(204);
      await undo(restored);
      const { reservations } = await store.readLedger();
      for (const { id } of [first, second]) {
        expect(reservations[id].status).toBe('cancelled');
        const reply = await store.staff.call(
          'post',
          store.path('/mutations'),
          store.mutation({
            type: 'reservation.update',
            id,
            changes: { allergies: ['そば'] },
          }),
        );
        expect(reply.data.results[0].reason.code).toBe('merged_away');
      }
    });
  });

  it('まとめた後も、キャンセルだけを元に戻せる', async () => {
    const { first, second, send } = await merge();
    expect((await send()).status).toBe(204);
    const { batch_id: batchId } =
      await api.db.reservation_events.findFirstOrThrow({
        where: { reservation_id: second.id, kind: 'cancelled' },
      });
    await submit({ type: 'batch.undo', batchId: batchId! });
    const { reservations } = await store.readLedger();
    expect(reservations[second.id].status).toBe('confirmed');
    expect(reservations[first.id]).toMatchObject({
      allergies: ['えび'],
      guestRequest: '窓側',
    });
  });

  it('残す予約を店舗が先にキャンセルしたら、もう一方をキャンセルしない', async () => {
    const { first, second, send } = await merge();
    const isMixed = before(CANCEL, () =>
      submit({
        type: 'reservation.action',
        id: first.id,
        action: 'cancel',
        cancelledBy: 'guest',
      }),
    );
    expect((await send()).code).toBe('EDITED_BY_OTHERS');
    expect(isMixed()).toBe(true);
    const { reservations } = await store.readLedger();
    expect(reservations[first.id].status).toBe('cancelled');
    expect(reservations[second.id].status).toBe('confirmed');
  });

  it('顧客の自動の結び付けが先に済んだだけなら、そのまままとめる', async () => {
    const { first, second, send } = await merge();
    const isMixed = before(WRITE, async () => {
      const guestId = (await store.readLedger()).reservations[first.id].guestId;
      await api.get(LedgerWriter).write({
        storeId: store.storeId,
        mutationId: randomUUID(),
        serviceDate: DATE,
        command: {
          type: 'reservation.update',
          id: first.id,
          changes: { guestId: null },
        },
        channel: 'staff',
        actor: { kind: 'system', job: 'guest_link' },
      });
      expect(guestId).not.toBeNull();
    });
    expect((await send()).status).toBe(204);
    expect(isMixed()).toBe(true);
    const { reservations } = await store.readLedger();
    expect(reservations[second.id].status).toBe('cancelled');
  });
});

// #2393 予約を変更した操作と同じトランザクションで、解消した案内を閉じる
describe.each([
  ['', 0],
  ['未対応の案内が新しい順に 500 件を超えていても、', 500],
])('%s席の重複・ブロックした卓の案内は、解消した操作で閉じる', (_, newer) => {
  const NEXT = addDays(DATE, 1);
  /** この店舗の «未対応» の案内。埋めた分は除く */
  const openCodes = async () =>
    (
      await api.db.inbox_items.findMany({
        where: {
          store_id: store.storeId,
          status: 'open',
          kind: { in: ['overlap', 'duplicate'] },
        },
        select: { payload: true },
      })
    ).map(({ payload }) => (payload as { code: string }).code);
  const fill = () =>
    api.db.inbox_items.createMany({
      data: Array.from({ length: newer }, (_, index) => ({
        store_id: store.storeId,
        kind: 'web_guard',
        payload: { code: 'filler' },
        created_at: new Date(Date.now() + 1_000 + index),
      })),
    });
  /** T1 に 2 件を重ねる。案内は、開始の遅い `late` に付く */
  const overlap = async () => {
    const tableIds = [store.tableIds[0]];
    const early = store.newReservation({ tableIds });
    const late = store.newReservation({
      startMs: store.at(18, 30),
      tableIds,
      onConflict: 'force',
    });
    await submit(early);
    await submit(late);
    expect(await openCodes()).toEqual(['overlapped']);
    await fill();
    return { early: early.id, late: late.id };
  };
  const block = async () => {
    const booked = store.newReservation({ tableIds: [store.tableIds[0]] });
    await submit(booked);
    await submit({
      type: 'block.add',
      blocks: [
        {
          id: randomUUID(),
          tableId: store.tableIds[0],
          startMs: store.at(17, 30),
          endMs: store.at(20),
        },
      ],
      onConflict: 'force',
    });
    expect(await openCodes()).toEqual(['table_blocked']);
    await fill();
    return booked.id;
  };
  const move = (id: string, startMs: number, serviceDate = DATE) =>
    submit(
      { type: 'reservation.update', id, changes: { startMs } },
      serviceDate,
    );
  const end = (id: string, action: 'cancel' | 'delete' | 'leave') =>
    submit({
      type: 'reservation.action',
      id,
      action,
      ...(action === 'cancel' && { cancelledBy: 'guest' }),
    });
  const DAY = 24 * 60 * 60_000;

  it.each<[string, (ids: { early: string; late: string }) => Promise<unknown>]>(
    [
      [
        '後の予約を空いている時刻へ移す',
        ({ late }) => move(late, store.at(21)),
      ],
      [
        '先の予約を空いている時刻へ移す',
        ({ early }) => move(early, store.at(21)),
      ],
      [
        '後の予約を別の日へ移す',
        ({ late }) => move(late, store.at(18) + DAY, NEXT),
      ],
      [
        '先の予約を別の日へ移す',
        ({ early }) => move(early, store.at(18) + DAY, NEXT),
      ],
      ['後の予約を削除する', ({ late }) => end(late, 'delete')],
      ['先の予約を削除する', ({ early }) => end(early, 'delete')],
      ['先の予約をキャンセルする', ({ early }) => end(early, 'cancel')],
      [
        '着席した先の予約が退店する',
        async ({ early }) => {
          await api.db.reservations.update({
            where: { id: early },
            data: { status: 'seated', seated_at: new Date() },
          });
          await end(early, 'leave');
        },
      ],
    ],
  )('席の重複: %s', async (_, settle) => {
    await settle(await overlap());
    expect(await openCodes()).toEqual([]);
  });

  it('席の重複: 相手の 1 件を別の日へ移しても、ほかの相手と重なったままなら残す', async () => {
    const { early, late } = await overlap();
    const third = store.newReservation({
      startMs: store.at(19),
      tableIds: [store.tableIds[0]],
      onConflict: 'force',
    });
    await submit(third);
    await move(early, store.at(18) + DAY, NEXT);
    const left = await api.db.inbox_items.findMany({
      where: { store_id: store.storeId, status: 'open', kind: 'overlap' },
    });
    expect(left.map((item) => item.reservation_id)).toEqual([third.id]);
    await end(late, 'delete');
    expect(await openCodes()).toEqual([]);
  });

  it.each<[string, (id: string) => Promise<unknown>]>([
    ['空いている時刻へ移す', (id) => move(id, store.at(20, 30))],
    ['別の日へ移す', (id) => move(id, store.at(18) + DAY, NEXT)],
    ['削除する', (id) => end(id, 'delete')],
  ])('ブロックした卓: 予約を%s', async (_, settle) => {
    await settle(await block());
    expect(await openCodes()).toEqual([]);
  });

  it('「確認済みにする」で閉じ、元に戻せる', async () => {
    await overlap();
    const { id } = await api.db.inbox_items.findFirstOrThrow({
      where: { store_id: store.storeId, kind: 'overlap' },
    });
    const batchId = await submit({ type: 'inbox.resolve', id });
    expect(await openCodes()).toEqual([]);
    await submit({ type: 'batch.undo', batchId });
    expect(await openCodes()).toEqual(['overlapped']);
  });
});
