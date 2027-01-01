import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  ImportJobDetail,
  ImportPreview,
  ImportRevertPreview,
  ImportTarget,
  PreviewImportInput,
} from '@shared/contracts/imports';
import { guessColumns, readTable, toColumnMap } from '@shared/domain/import';
import { BusinessTransaction, type Tx } from '../../src/core/business';
import { OutboxDispatcher } from '../../src/core/ledger';
import { ImportRunner } from '../../src/v1/business/stores/imports/import-runner';
import { startTestApi, type TestApi } from './support/api';
import {
  createTestRestaurant,
  createTestStore,
  DATE,
  passSecondFactor,
  type TestMember,
  type TestStore,
} from './support/store';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
jest.setTimeout(90_000);

const csv = (...lines: string[]) => `${lines.join('\n')}\n`;
type Answers = Partial<Omit<PreviewImportInput, 'columnMap'>>;

async function openStore() {
  const store = await createTestStore(api);
  await passSecondFactor(api, store.owner);
  return store;
}
const upload = (
  store: TestStore,
  kind: ImportTarget,
  text: string,
  member: TestMember = store.owner,
) =>
  api.caller({
    authorization: `Bearer ${member.token}`,
    'content-type': 'application/octet-stream',
  })<ImportJobDetail>(
    'post',
    store.path(`/imports?kind=${kind}&fileName=list.csv`),
    Buffer.from(text, 'utf8'),
  );
/** 画面と同じように、列は自動の割り当てのまま使う */
function mapOf(kind: ImportTarget, text: string) {
  const read = readTable(text, { kind });
  if (!read.ok) throw new Error(read.reason);
  return toColumnMap(read.table, kind, guessColumns(read.table, kind));
}
async function preview(
  store: TestStore,
  kind: ImportTarget,
  text: string,
  answers: Answers = {},
) {
  const job = await upload(store, kind, text);
  expect([job.status, job.code]).toEqual([201, null]);
  const reply = await store.owner.call<ImportPreview>(
    'post',
    store.path(`/imports/${job.data.id}/preview`),
    { ...answers, columnMap: mapOf(kind, text) },
  );
  return { id: job.data.id, ...reply };
}
async function settle(store: TestStore, id: string): Promise<ImportJobDetail> {
  for (let count = 0; count < 300; count += 1) {
    const { data } = await store.owner.call<ImportJobDetail>(
      'get',
      store.path(`/imports/${id}`),
    );
    if (data.status !== 'running') return data;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('IMPORT_STILL_RUNNING');
}
async function run(store: TestStore, id: string, planKey: string) {
  const reply = await store.owner.call<ImportJobDetail>(
    'post',
    store.path(`/imports/${id}/run`),
    { planKey, hasConfirmedRights: true },
  );
  expect([reply.status, reply.code]).toEqual([200, null]);
  return settle(store, id);
}
async function revert(store: TestStore, id: string) {
  const { data: plan } = await store.owner.call<ImportRevertPreview>(
    'get',
    store.path(`/imports/${id}/revert`),
  );
  const reply = await store.owner.call(
    'post',
    store.path(`/imports/${id}/revert`),
  );
  expect(reply.status).toBe(200);
  return { plan, job: await settle(store, id) };
}
const guestsOf = (store: TestStore) =>
  api.db.guests.findMany({
    where: { organization_id: store.organizationId },
    orderBy: { name: 'asc' },
  });

const GUESTS = csv(
  '氏名,フリガナ,電話番号,アレルギー,来店回数,最終来店日',
  '青木 花,アオキ ハナ,090-1111-0001,えび,12,2026-11-02',
  '石田 進,イシダ ススム,090-1111-0002,,3,2026-10-20',
  '青木花,,09011110001,かに,,',
  '上野 光,,090-1111-0003,,,',
);

describe('顧客の取り込み', () => {
  it('確認の件数のまま登録し、同じ人の行は 1 人にまとめる。取り消すと、元からいた顧客だけが残る', async () => {
    const store = await openStore();
    const known = await api.db.guests.create({
      data: {
        organization_id: store.organizationId,
        name: '上野 光',
        phone_e164: '+819011110003',
        note: '窓側の席を希望',
      },
    });
    const planned = await preview(store, 'guests', GUESTS);
    expect(planned.data.summary).toMatchObject({
      dataRows: 4,
      create: 2,
      intoRow: 1,
      unchanged: 1,
      ask: 0,
      isBalanced: true,
      isReady: true,
    });

    const job = await run(store, planned.id, planned.data.planKey);
    expect(job).toMatchObject({ status: 'done', failedRows: 0 });
    expect(job.revertUntilMs).toBeGreaterThan(Date.now() + 13 * 86_400_000);
    const guests = await guestsOf(store);
    expect(guests).toHaveLength(3);
    const aoki = guests.find((guest) => guest.phone_e164 === '+819011110001');
    expect(aoki).toMatchObject({ imported_visit_count: 12 });
    expect([...(aoki?.allergies ?? [])].sort()).toEqual(['えび', 'かに']);

    // 取り込みの後に店舗が変更した顧客は、取り消しても残す
    await api.db.guests.update({
      where: { id: aoki!.id },
      data: { note: '常連' },
    });
    const { plan, job: reverted } = await revert(store, planned.id);
    expect(plan).toMatchObject({ remove: 1, keepEdited: 1 });
    expect(reverted.status).toBe('reverted');
    const left = await guestsOf(store);
    expect(left.map((guest) => guest.id).sort()).toEqual(
      [known.id, aoki!.id].sort(),
    );
    expect(left.find((guest) => guest.id === known.id)?.note).toBe(
      '窓側の席を希望',
    );
    const [{ count }] = await api.db.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM booking.import_rows
      WHERE job_id = ${planned.id}::uuid AND (record IS NOT NULL OR applied IS NOT NULL OR previous IS NOT NULL)`;
    expect(count).toBe(0);
  });

  it('電話番号が同じで名前が違う行は、店舗が選ぶまで実行できない', async () => {
    const store = await openStore();
    const known = await api.db.guests.create({
      data: {
        organization_id: store.organizationId,
        name: '田中 一郎',
        phone_e164: '+819022220001',
      },
    });
    const text = csv('氏名,電話番号', '鈴木 二郎,090-2222-0001');
    const asked = await preview(store, 'guests', text);
    expect(asked.data.summary).toMatchObject({ ask: 1, isReady: false });
    expect(asked.data.asks).toEqual([
      expect.objectContaining({
        rowNo: 2,
        name: '鈴木 二郎',
        candidates: [expect.objectContaining({ guestId: known.id })],
      }),
    ]);
    const early = await store.owner.call(
      'post',
      store.path(`/imports/${asked.id}/run`),
      { planKey: asked.data.planKey, hasConfirmedRights: true },
    );
    expect([early.status, early.code]).toEqual([422, 'IMPORT_NOT_READY']);

    const answered = await preview(store, 'guests', text, {
      choices: { 2: 'separate' },
    });
    await run(store, answered.id, answered.data.planKey);
    expect((await guestsOf(store)).map((guest) => guest.name)).toEqual([
      '田中 一郎',
      '鈴木 二郎',
    ]);
  });

  it('同じファイルをもう一度取り込んでも増えない。ファイルで変わった項目だけが変わり、店舗の変更は残る', async () => {
    const store = await openStore();
    const first = await preview(store, 'guests', GUESTS);
    await run(store, first.id, first.data.planKey);
    const before = await guestsOf(store);
    await api.db.guests.update({
      where: { id: before.find((g) => g.phone_e164 === '+819011110002')!.id },
      data: { name_kana: 'イシダ シン' },
    });

    const again = await preview(store, 'guests', GUESTS);
    expect(again.data.summary).toMatchObject({ create: 0, updated: 0 });
    const next = GUESTS.replace('えび', 'えび、そば');
    const changed = await preview(store, 'guests', next);
    expect(changed.data.summary).toMatchObject({ create: 0, updated: 1 });
    await run(store, changed.id, changed.data.planKey);
    const after = await guestsOf(store);
    expect(after).toHaveLength(before.length);
    expect(
      after.find((g) => g.phone_e164 === '+819011110001')?.allergies,
    ).toContain('そば');
    expect(after.find((g) => g.phone_e164 === '+819011110002')?.name_kana).toBe(
      'イシダ シン',
    );
  });

  it('確認の後に登録済みの内容が変わったら、もう一度確認してもらう', async () => {
    const store = await openStore();
    const planned = await preview(store, 'guests', GUESTS);
    await api.db.guests.create({
      data: {
        organization_id: store.organizationId,
        name: '石田 進',
        phone_e164: '+819011110002',
      },
    });
    const late = await store.owner.call(
      'post',
      store.path(`/imports/${planned.id}/run`),
      { planKey: planned.data.planKey, hasConfirmedRights: true },
    );
    expect([late.status, late.code]).toEqual([409, 'IMPORT_PLAN_CHANGED']);
  });

  it('権限の無い人・ほかの店舗・練習用の店舗・読めないファイルを断る', async () => {
    const store = await openStore();
    expect((await upload(store, 'guests', GUESTS, store.staff)).status).toBe(
      403,
    );
    const planned = await preview(store, 'guests', GUESTS);
    const other = await openStore();
    expect(
      (await other.owner.call('get', other.path(`/imports/${planned.id}`)))
        .status,
    ).toBe(404);
    const excel = await upload(store, 'guests', 'PK\u0003\u0004xxxx');
    expect([excel.code, excel.body.details?.reason]).toEqual([
      'IMPORT_FILE_NOT_ACCEPTED',
      'spreadsheet_file',
    ]);
    const demo = await createTestStore(api, { isDemo: true });
    await passSecondFactor(api, demo.owner);
    expect((await upload(demo, 'guests', GUESTS)).code).toBe(
      'STORE_IS_PRACTICE',
    );
  });

  it('期限を過ぎると、ファイルと顧客の情報を控えから削除する', async () => {
    const store = await openStore();
    const planned = await preview(store, 'guests', GUESTS);
    await run(store, planned.id, planned.data.planKey);
    const draft = await preview(store, 'guests', GUESTS);
    await api.get(ImportRunner).purge(new Date(Date.now() + 15 * 86_400_000));
    const job = await api.db.import_jobs.findUniqueOrThrow({
      where: { id: planned.id },
    });
    expect(job).toMatchObject({ file_path: null, decisions: {} });
    const [{ count }] = await api.db.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM booking.import_rows
      WHERE job_id = ${planned.id}::uuid AND (record IS NOT NULL OR applied IS NOT NULL)`;
    expect(count).toBe(0);
    expect(await api.db.import_jobs.count({ where: { id: draft.id } })).toBe(0);
    expect(
      (
        await store.owner.call(
          'get',
          store.path(`/imports/${planned.id}/revert`),
        )
      ).code,
    ).toBe('IMPORT_NOT_REVERTIBLE');
  });
});

describe('予約の取り込み', () => {
  const FUTURE = csv(
    '予約番号,予約日,時間,人数,お名前,電話番号,メール,メモ,経路',
    `A-1,${DATE},18:00,2,青木 花,090-3333-0001,hana@example.com,窓側,電話`,
    `A-2,${DATE},18:00,4,石田 進,090-3333-0002,,,Web`,
    `A-3,${DATE},18:00,4,上野 光,090-3333-0003,,,Web`,
    `A-4,${DATE},18:00,4,江口 実,090-3333-0004,,,Web`,
  );
  const reservationsOf = (store: TestStore) =>
    api.db.reservations.findMany({
      where: { store_id: store.storeId, status: { not: 'deleted' } },
      orderBy: { external_id: 'asc' },
      include: { reservation_tables: true },
    });

  it('満席でもすべて登録し、客へ連絡を送らない。取り消すと、変更した予約だけが残る', async () => {
    const store = await openStore();
    const planned = await preview(store, 'future_reservations', FUTURE);
    expect(planned.data).toMatchObject({
      newGuests: 4,
      summary: { create: 4, isReady: true },
    });
    const job = await run(store, planned.id, planned.data.planKey);
    expect(job).toMatchObject({ status: 'done', failedRows: 0, failures: [] });

    const rows = await reservationsOf(store);
    expect(rows.map((row) => row.external_id)).toEqual([
      'A-1',
      'A-2',
      'A-3',
      'A-4',
    ]);
    expect(rows.every((row) => row.status === 'confirmed')).toBe(true);
    expect(rows.every((row) => row.source === 'import')).toBe(true);
    expect(rows.every((row) => row.guest_id !== null)).toBe(true);
    // 4 名の卓は 2 つ。3 組目の 4 名は «席が未定» で残る
    expect(rows.filter((row) => row.is_unassigned)).toHaveLength(1);
    expect(
      await api.db.messages.count({ where: { store_id: store.storeId } }),
    ).toBe(0);
    expect(
      await api.db.inbox_items.count({
        where: { store_id: store.storeId, kind: 'new' },
      }),
    ).toBe(0);

    const again = await preview(store, 'future_reservations', FUTURE);
    expect(again.data.summary).toMatchObject({ create: 0, updated: 0 });

    // 店舗の人が操作した予約
    const [touched] = rows;
    await api.db.reservation_events.create({
      data: {
        store_id: store.storeId,
        reservation_id: touched.id,
        kind: 'updated',
        actor_kind: 'member',
      },
    });
    const { plan, job: reverted } = await revert(store, planned.id);
    expect(plan).toMatchObject({ remove: 3, keepInUse: 1 });
    expect(reverted.status).toBe('reverted');
    expect((await reservationsOf(store)).map((row) => row.id)).toEqual([
      touched.id,
    ]);
    // 残った予約の顧客だけが残る
    expect(await guestsOf(store)).toHaveLength(1);
  });

  it('日時と人数の変更は、同じ予約に反映する', async () => {
    const store = await openStore();
    const planned = await preview(store, 'future_reservations', FUTURE);
    await run(store, planned.id, planned.data.planKey);
    const moved = FUTURE.replace(`A-1,${DATE},18:00,2`, `A-1,${DATE},20:30,3`);
    const changed = await preview(store, 'future_reservations', moved);
    expect(changed.data.summary).toMatchObject({ create: 0, updated: 1 });
    const job = await run(store, changed.id, changed.data.planKey);
    expect(job).toMatchObject({ status: 'done', failures: [] });
    const [row] = await reservationsOf(store);
    expect(row).toMatchObject({ external_id: 'A-1', party_size: 3 });
    expect(row.start_at.toISOString()).toBe(
      new Date(`${DATE}T20:30:00+09:00`).toISOString(),
    );
    await revert(store, changed.id);
    const [restored] = await reservationsOf(store);
    expect(restored).toMatchObject({ party_size: 2 });
  });

  it('過去の予約は顧客の来店履歴になり、取り消すと来店回数も戻る', async () => {
    const store = await openStore();
    const past = csv(
      '予約番号,予約日,時間,人数,お名前,電話番号,状況,会計金額',
      'P-1,2026-03-01,18:00,2,青木 花,090-4444-0001,来店済み,"12,000"',
      'P-2,2026-05-01,19:00,3,青木 花,090-4444-0001,来店済み,8000',
      'P-3,2026-06-01,19:00,3,石田 進,090-4444-0002,キャンセル,',
    );
    const planned = await preview(store, 'past_reservations', past);
    expect(planned.data).toMatchObject({
      newGuests: 2,
      summary: { create: 3, isReady: true },
    });
    const job = await run(store, planned.id, planned.data.planKey);
    expect(job).toMatchObject({ status: 'done', failedRows: 0 });
    expect(
      (await reservationsOf(store)).map((row) => [row.external_id, row.status]),
    ).toEqual([
      ['P-1', 'left'],
      ['P-2', 'left'],
      ['P-3', 'cancelled'],
    ]);
    const visits = async () =>
      (await guestsOf(store)).map((guest) => guest.visit_count).sort();
    // 数え直しは送信待ちの列で行う
    for (let count = 0; count < 50 && (await visits())[1] !== 2; count += 1)
      await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await visits()).toEqual([0, 2]);

    await revert(store, planned.id);
    expect(await reservationsOf(store)).toHaveLength(0);
    expect(await guestsOf(store)).toHaveLength(0);
  });
});

// #2364 途中で止まった取り込みは、残りだけをやり直す。やり直しで «登録し終えた» と取り違えると、予約が失われる
describe('取り込みの途中で失敗する', () => {
  afterEach(() => jest.restoreAllMocks());
  const WRITES = /^(create|update|upsert|delete|\$executeRaw)/;
  /**
   * 取り込みを進める処理の、`n` 回目の書き込みを失敗させる。`twice` は、続けて 2 回とも失敗させる。
   * `stop` は処理がそこで停止した場合で、その回の残りの読み書きは 1 つも届かない
   */
  const failWrite = (n: number, mode: 'once' | 'twice' | 'stop') => {
    const runner = api.get(ImportRunner) as unknown as {
      step: (jobId: string, attempt: number) => Promise<void>;
      cached: object | null;
    };
    const transaction = api.get(BusinessTransaction);
    const inStep = new AsyncLocalStorage<true>();
    let count = 0;
    let isStopped = false;
    const reach = (name: string) => {
      if (WRITES.test(name)) count += 1;
      const isHit =
        WRITES.test(name) &&
        (count === n || (mode === 'twice' && count === n + 1));
      if (isHit && mode === 'stop') isStopped = true;
      if (isHit || isStopped) throw new Error('DB_LOST');
    };
    const wrap = <T extends object>(target: T): T =>
      new Proxy(target, {
        get(_target, key) {
          const value = Reflect.get(target, key) as unknown;
          if (typeof key !== 'string') return value;
          if (typeof value === 'function') {
            return async (...args: unknown[]) => {
              reach(key);
              return (await value.apply(target, args)) as unknown;
            };
          }
          return value && typeof value === 'object' ? wrap(value) : value;
        },
      });
    const { db } = transaction;
    jest
      .spyOn(transaction, 'db', 'get')
      .mockImplementation(() => (inStep.getStore() ? wrap(db) : db));
    const run = transaction.run.bind(transaction);
    jest.spyOn(transaction, 'run').mockImplementation(async (work, options) => {
      if (!inStep.getStore()) return run(work, options);
      reach('run');
      return run((tx: Tx) => work(wrap(tx)), options);
    });
    const step = runner.step.bind(runner);
    jest.spyOn(runner, 'step').mockImplementation((...args) =>
      inStep
        .run(true, () => step(...args))
        .finally(() => {
          // 止まった処理が覚えていたことは、やり直す処理には渡らない
          if (isStopped) runner.cached = null;
          isStopped = false;
        }),
    );
    return { isReached: () => count >= (mode === 'twice' ? n + 1 : n) };
  };
  /** やり直しまでの待ち時間を飛ばして、終わるまで進める */
  const finish = async (store: TestStore, id: string, planKey: string) => {
    await store.owner.call('post', store.path(`/imports/${id}/run`), {
      planKey,
      hasConfirmedRights: true,
    });
    for (let round = 0; round < 10; round += 1) {
      await api.db
        .$executeRaw`UPDATE booking.outbox SET next_attempt_at = now() WHERE status = 'pending' AND store_id = ${store.storeId}::uuid`;
      await api.get(OutboxDispatcher).drain();
      const { data } = await store.owner.call<ImportJobDetail>(
        'get',
        store.path(`/imports/${id}`),
      );
      if (data.status !== 'running') return data;
    }
    throw new Error('IMPORT_STILL_RUNNING');
  };
  const HEAD = '予約番号,予約日,時間,人数,お名前,電話番号,状況';
  // 1 行目は取り込みの対象にならない日。登録しない行の結果が、顧客の登録より先に残りうる
  const FILES = {
    future_reservations: csv(
      HEAD,
      'N-0,2026-01-10,18:00,2,江口 実,090-5555-0000,',
      `N-1,${DATE},18:00,2,青木 花,090-5555-0001,`,
      `N-2,${DATE},18:00,2,石田 進,090-5555-0002,`,
    ),
    past_reservations: csv(
      HEAD,
      `N-0,${DATE},18:00,2,江口 実,090-5555-0000,`,
      'N-1,2026-03-01,18:00,2,青木 花,090-5555-0001,来店済み',
      'N-2,2026-03-02,18:00,2,石田 進,090-5555-0002,来店済み',
    ),
  };

  it.each([
    ['future_reservations', 'stop'],
    ['future_reservations', 'once'],
    ['future_reservations', 'twice'],
    ['past_reservations', 'stop'],
    ['past_reservations', 'once'],
    ['past_reservations', 'twice'],
  ] as const)(
    '%s: どの書き込みで失敗しても（%s）、やり直した後に顧客と予約がそろう',
    async (kind, mode) => {
      const results: object[] = [];
      let isReached = true;
      for (let n = 1; isReached; n += 1) {
        const store = await openStore();
        const planned = await preview(store, kind, FILES[kind]);
        expect(planned.data).toMatchObject({
          newGuests: 2,
          summary: { create: 2, skip: 1, isReady: true },
        });
        const fault = failWrite(n, mode);
        const job = await finish(store, planned.id, planned.data.planKey);
        isReached = fault.isReached();
        jest.restoreAllMocks();
        const rows = await api.db.reservations.findMany({
          where: { store_id: store.storeId },
          orderBy: { external_id: 'asc' },
          include: { guests: true },
        });
        results.push({
          n,
          status: job.status,
          failures: job.failures,
          guests: (await guestsOf(store)).length,
          bookings: rows.map((row) => [row.external_id, row.guests?.name]),
        });
      }
      expect(results.length).toBeGreaterThan(5);
      expect(results).toEqual(
        results.map((_, index) => ({
          n: index + 1,
          status: 'done',
          failures: [],
          guests: 2,
          bookings: [
            ['N-1', '青木 花'],
            ['N-2', '石田 進'],
          ],
        })),
      );
    },
  );

  // やり直しても登録できない行を待ち続けると、残りの行も登録されない
  it.each(['future_reservations', 'past_reservations'] as const)(
    '%s: 行の内容が原因の失敗は、やり直さずにその行だけを結果に残す',
    async (kind) => {
      const store = await openStore();
      const known = await api.db.guests.create({
        data: {
          organization_id: store.organizationId,
          name: '青木 花',
          phone_e164: '+819055550001',
        },
      });
      const planned = await preview(store, kind, FILES[kind]);
      expect(planned.data).toMatchObject({ newGuests: 1 });
      const runner = api.get(ImportRunner) as unknown as {
        step: (jobId: string, attempt: number) => Promise<void>;
      };
      const step = runner.step.bind(runner);
      // 内容を確かめた後に、結び付ける相手の顧客が削除された
      const spy = jest
        .spyOn(runner, 'step')
        .mockImplementation(async (...args) => {
          await api.db.guests.deleteMany({ where: { id: known.id } });
          return step(...args);
        });
      const job = await finish(store, planned.id, planned.data.planKey);
      expect(job).toMatchObject({
        status: 'done',
        failures: [{ rowNo: 3, code: 'WRITE_FAILED' }],
      });
      expect(spy).toHaveBeenCalledTimes(1);
      const rows = await api.db.reservations.findMany({
        where: { store_id: store.storeId },
      });
      expect(rows.map((row) => row.external_id)).toEqual(['N-2']);
    },
  );

  it('登録しない行の結果だけが残って止まっていた取り込みも、続きから顧客と予約がそろう', async () => {
    const store = await openStore();
    const planned = await preview(
      store,
      'future_reservations',
      FILES.future_reservations,
    );
    await api.db.import_rows.create({
      data: {
        job_id: planned.id,
        row_no: 2,
        outcome: 'skipped',
        skip_reason: 'already_past',
      },
    });
    const job = await finish(store, planned.id, planned.data.planKey);
    expect(job).toMatchObject({ status: 'done', failures: [] });
    expect(await guestsOf(store)).toHaveLength(2);
    expect(
      await api.db.reservations.count({ where: { store_id: store.storeId } }),
    ).toBe(2);
  });
});

describe('メニューの取り込み', () => {
  it('下書きのメニューとして登録し、税込か税抜かを確かめてから実行する。取り消すとメニューごと無くなる', async () => {
    const store = await openStore();
    const restaurantId = await createTestRestaurant(api, '取り込みの店舗');
    await api.db.stores.update({
      where: { id: store.storeId },
      data: { restaurant_id: restaurantId },
    });
    const text = csv(
      'メニュー,カテゴリ,商品名,価格,説明',
      'ディナー,焼き物,焼き鳥 盛り合わせ,980,5 本',
      'ディナー,焼き物,手羽先,480,',
      'ディナー,飲み物,生ビール,600,',
    );
    const asked = await preview(store, 'menus', text);
    expect(asked.data).toMatchObject({
      needsTaxAnswer: true,
      summary: { create: 3, isReady: false },
    });
    const planned = await preview(store, 'menus', text, {
      priceIncludesTax: true,
    });
    const job = await run(store, planned.id, planned.data.planKey);
    expect(job).toMatchObject({ status: 'done', failures: [] });
    const menus = await api.db.restaurant_menus.findMany({
      where: { owner_store_id: store.storeId, deleted_at: null },
      include: {
        restaurant_menu_sections: true,
        restaurant_menu_items: { orderBy: { sort_order: 'asc' } },
      },
    });
    expect(menus).toHaveLength(1);
    expect(menus[0]).toMatchObject({ name: 'ディナー', is_published: false });
    expect(menus[0].restaurant_menu_sections.map((row) => row.name)).toEqual([
      '焼き物',
      '飲み物',
    ]);
    expect(
      menus[0].restaurant_menu_items.map((row) => [
        row.name,
        Number(row.price_amount),
        row.is_alcohol,
      ]),
    ).toEqual([
      ['焼き鳥 盛り合わせ', 980, false],
      ['手羽先', 480, false],
      ['生ビール', 600, true],
    ]);

    const again = await preview(store, 'menus', text, {
      priceIncludesTax: true,
    });
    expect(again.data.summary).toMatchObject({ create: 0, updated: 0 });
    await revert(store, planned.id);
    expect(
      await api.db.restaurant_menus.count({
        where: { owner_store_id: store.storeId, deleted_at: null },
      }),
    ).toBe(0);
  });
});
