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
import { LedgerWriter, OutboxDispatcher } from '../../src/core/ledger';
import { ImportRunner } from '../../src/v1/business/stores/imports/import-runner';
import { startTestApi, type TestApi } from './support/api';
import {
  addSection,
  changeDish,
  createTestCategories,
  dishNames,
  newDish,
  newDishes,
  openShop,
  readCatalog,
  readDishes,
} from './support/menu';
import {
  createTestStore,
  DATE,
  passSecondFactor,
  type TestMember,
  type TestStore,
} from './support/store';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
  await createTestCategories(api);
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
/**
 * 取り消しの処理が対象を決めた後、書き込む前に、1 回だけ `work` を行う
 */
async function revertWhile(
  store: TestStore,
  id: string,
  work: () => Promise<unknown>,
) {
  const runner = api.get(ImportRunner);
  const planRevert = runner.planRevert.bind(runner);
  let isDone = false;
  const spy = jest
    .spyOn(runner, 'planRevert')
    .mockImplementation(async (job) => {
      const plan = await planRevert(job);
      const row = await api.db.import_jobs.findUniqueOrThrow({
        where: { id },
        select: { status: true },
      });
      if (row.status === 'running' && !isDone) {
        isDone = true;
        await work();
      }
      return plan;
    });
  const reverted = await revert(store, id);
  spy.mockRestore();
  expect(isDone).toBe(true);
  return reverted;
}
const guestsOf = (store: TestStore) =>
  api.db.guests.findMany({
    where: { organization_id: store.organizationId },
    orderBy: { name: 'asc' },
  });

/** 顧客の自動の結び付けと整理が終わった後に、一覧に残る顧客 */
const shownGuests = async (store: TestStore) => {
  for (let i = 0; i < 5; i++) {
    if ((await api.get(OutboxDispatcher).drain()) === 0) break;
  }
  return (await guestsOf(store)).filter((row) => row.anonymized_at === null);
};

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

// #2405 確認・計画の後に店舗が変更した内容は、上書きせずに残し、どれを残したかを結果で返す
describe('顧客の取り込みと取り消しの途中で、店舗が変更する', () => {
  afterEach(() => jest.restoreAllMocks());
  const HEAD = '氏名,電話番号,メモ,来店回数';
  const change = (store: TestStore, name: string, data: object) =>
    api.db.guests.updateMany({
      where: { organization_id: store.organizationId, name },
      data,
    });
  const importOnce = async (store: TestStore, ...rows: string[]) => {
    const planned = await preview(store, 'guests', csv(HEAD, ...rows));
    return run(store, planned.id, planned.data.planKey);
  };

  it('13. 店舗の変更を残して更新しなかった項目を、取り込みの結果で返す', async () => {
    const store = await openStore();
    const FIRST = ['青木 花,090-1111-0001,窓側,3', '石田 進,090-1111-0002,,1'];
    await importOnce(store, ...FIRST);
    const runner = api.get(ImportRunner) as unknown as {
      step: (jobId: string, attempt: number) => Promise<void>;
    };
    const step = runner.step.bind(runner);
    jest.spyOn(runner, 'step').mockImplementationOnce(async (...args) => {
      await change(store, '青木 花', { note: '常連' });
      return step(...args);
    });
    const job = await importOnce(
      store,
      '青木 花,090-1111-0001,個室,5',
      FIRST[1],
    );
    expect(
      await api.db.guests.findFirst({
        where: { organization_id: store.organizationId, name: '青木 花' },
      }),
    ).toMatchObject({ note: '常連', imported_visit_count: 5 });
    expect(job).toMatchObject({
      status: 'done',
      keptRows: 1,
      kept: [{ rowNo: 2, name: '青木 花', booking: null, fields: ['note'] }],
    });
  });

  it('12. 取り消しの途中で変更した項目と顧客は、元に戻さずに残す', async () => {
    const store = await openStore();
    await importOnce(store, '青木 花,090-1111-0001,窓側,3');
    const { id } = await importOnce(
      store,
      '青木 花,090-1111-0001,個室,5',
      '石田 進,090-1111-0002,,1',
      '上野 光,090-1111-0003,,1',
    );
    const { job } = await revertWhile(store, id, async () => {
      await change(store, '青木 花', { note: '常連' });
      await change(store, '石田 進', { note: '記念日' });
    });
    expect(await guestsOf(store)).toMatchObject([
      { name: '石田 進', note: '記念日' },
      { name: '青木 花', note: '常連', imported_visit_count: 3 },
    ]);
    expect(job).toMatchObject({
      revertKeptRows: 2,
      revertKept: [
        { rowNo: 2, name: '青木 花', fields: ['note'] },
        { rowNo: 3, name: '石田 進', fields: ['note'] },
      ],
    });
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

// #2393 確認の画面を見て実行した後、行を書き込むまでの間に、店舗が同じ予約を保存する
describe('取り込みの実行中に、店舗が予約を変更する', () => {
  afterEach(() => jest.restoreAllMocks());
  const HEAD =
    '予約番号,予約日,時間,人数,お名前,電話番号,メモ,ご要望,テーブル,状況';
  const DAYS = { future_reservations: DATE, past_reservations: '2026-03-01' };
  type Kind = keyof typeof DAYS;
  const fileOf = (kind: Kind, ...rows: string[]) =>
    csv(HEAD, ...rows.map((row) => row.replace('DAY', DAYS[kind])));
  const FIRST = [
    'E-1,DAY,18:00,2,青木 花,090-6666-0001,窓側,,T1,',
    'E-2,DAY,18:00,2,石田 進,090-6666-0002,,,T2,',
  ];
  const importOnce = async (store: TestStore, kind: Kind, rows: string[]) => {
    const planned = await preview(store, kind, fileOf(kind, ...rows));
    const job = await run(store, planned.id, planned.data.planKey);
    expect(job).toMatchObject({ status: 'done', failures: [] });
    return planned.id;
  };
  /** 行を書き込む直前に、1 回だけ `work` を行う */
  const importWhile = async (
    store: TestStore,
    kind: Kind,
    rows: string[],
    work: () => Promise<unknown>,
  ) => {
    const planned = await preview(store, kind, fileOf(kind, ...rows));
    expect(planned.data.summary).toMatchObject({ keptFields: 0 });
    const runner = api.get(ImportRunner) as unknown as {
      step: (jobId: string, attempt: number) => Promise<void>;
    };
    const step = runner.step.bind(runner);
    const spy = jest
      .spyOn(runner, 'step')
      .mockImplementationOnce(async (...args) => {
        await work();
        return step(...args);
      });
    const job = await run(store, planned.id, planned.data.planKey);
    expect(spy).toHaveBeenCalled();
    return job;
  };
  const bookingOf = (store: TestStore, externalId: string) =>
    api.db.reservations.findFirstOrThrow({
      where: { store_id: store.storeId, external_id: externalId },
      include: { reservation_tables: true, guests: true },
    });
  const save = async (
    store: TestStore,
    kind: Kind,
    command: Parameters<TestStore['mutation']>[0],
    { call } = store.staff,
  ) => {
    const reply = await call(
      'post',
      store.path('/mutations'),
      store.mutation(command, { serviceDate: DAYS[kind] }),
    );
    expect(reply.data.results[0]).toMatchObject({
      outcome: 'applied',
      reason: null,
    });
  };

  it.each(['future_reservations', 'past_reservations'] as const)(
    '%s: 店舗が変更した項目と顧客はそのまま残し、ほかの項目だけを更新して、更新しなかった項目を結果で返す',
    async (kind) => {
      const store = await openStore();
      await importOnce(store, kind, FIRST);
      const chosen = await api.db.guests.create({
        data: {
          organization_id: store.organizationId,
          name: '江口 実',
          phone_e164: '+819066660009',
        },
      });
      const { id } = await bookingOf(store, 'E-1');
      const other = await bookingOf(store, 'E-2');
      const job = await importWhile(
        store,
        kind,
        [
          'E-1,DAY,18:00,4,青木 花子,090-6666-0011,個室,アレルギーの相談,T1,',
          'E-2,DAY,18:00,3,石田 進,090-6666-0002,,,T2,',
        ],
        async () => {
          await save(store, kind, {
            type: 'reservation.update',
            id,
            changes: { staffNote: '席の希望を確認済み', guestId: chosen.id },
          });
        },
      );
      expect(job).toMatchObject({ status: 'done', failures: [] });
      const row = await bookingOf(store, 'E-1');
      expect(row).toMatchObject({
        party_size: 4,
        guest_id: chosen.id,
        guest_name: '青木 花子',
        guest_phone_e164: '+819066660011',
        staff_note: '席の希望を確認済み',
        guest_request: 'アレルギーの相談',
      });
      expect(await bookingOf(store, 'E-2')).toMatchObject({
        party_size: 3,
        guest_id: other.guest_id,
      });
      expect(job).toMatchObject({
        keptRows: 1,
        kept: [
          {
            rowNo: 2,
            name: '青木 花子',
            booking: {
              serviceDate: DAYS[kind],
              startMs: row.start_at.getTime(),
            },
            fields: ['staffNote', 'guestId'],
          },
        ],
      });
      // 取り込みが登録した顧客は、予約が別の顧客に結び付いた後に、予約の無いまま一覧に残さない
      expect((await shownGuests(store)).map(({ name }) => name)).toEqual([
        '江口 実',
        '石田 進',
      ]);
    },
  );

  it.each(['future_reservations', 'past_reservations'] as const)(
    '%s: 日時を店舗が変更した予約は、日時を元に戻さない。名前か電話番号の片方を変更した予約は、両方と顧客を残す',
    async (kind) => {
      const store = await openStore();
      await importOnce(store, kind, FIRST);
      const moved = await bookingOf(store, 'E-1');
      const renamed = await bookingOf(store, 'E-2');
      const job = await importWhile(
        store,
        kind,
        [
          'E-1,DAY,20:00,2,青木 花,090-6666-0001,個室,,T1,',
          'E-2,DAY,18:00,2,石田 進,090-6666-0012,入口の近く,,T2,',
        ],
        async () => {
          await api.db.$executeRaw`
            UPDATE booking.reservations SET start_at = start_at - interval '30 minutes', end_at = end_at - interval '30 minutes'
            WHERE id = ${moved.id}::uuid`;
          await save(store, kind, {
            type: 'reservation.update',
            id: renamed.id,
            changes: { guestPhoneE164: '+819066660022' },
          });
        },
      );
      expect(job).toMatchObject({ status: 'done', failures: [] });
      const after = await bookingOf(store, 'E-1');
      expect(after.start_at.getTime()).toBe(
        moved.start_at.getTime() - 30 * 60_000,
      );
      expect(after.staff_note).toBe('個室');
      expect(await bookingOf(store, 'E-2')).toMatchObject({
        guest_phone_e164: '+819066660022',
        staff_note: '入口の近く',
      });
      expect(job.keptRows).toBe(2);
      expect(job.kept.map(({ rowNo, fields }) => [rowNo, fields])).toEqual([
        [2, ['startMinute', 'startMs']],
        [3, ['guestPhoneE164']],
      ]);
    },
  );

  it('店舗が移動した卓と、来店を登録した予約は、ファイルの卓・キャンセルで上書きしない', async () => {
    const kind = 'future_reservations';
    const store = await openStore();
    const [late, early] = [FIRST[0].replace('18:00', '20:30'), FIRST[1]];
    await importOnce(store, kind, [late, early]);
    const [seated, moved] = [
      await bookingOf(store, 'E-1'),
      await bookingOf(store, 'E-2'),
    ];
    const counter = store.tableIds[2];
    const job = await importWhile(
      store,
      kind,
      [`${late}キャンセル`, early.replace('T2', 'T1')],
      async () => {
        // 来店の登録は当日にだけできる。登録した後の状態だけを作る
        await api.db.reservations.update({
          where: { id: seated.id },
          data: { status: 'seated', seated_at: new Date() },
        });
        await save(store, kind, {
          type: 'seating.assign',
          reservationId: moved.id,
          tableIds: [counter],
        });
      },
    );
    expect(job).toMatchObject({ status: 'done', failures: [] });
    expect((await bookingOf(store, 'E-1')).status).toBe('seated');
    expect(
      (await bookingOf(store, 'E-2')).reservation_tables.map(
        (line) => line.table_id,
      ),
    ).toEqual([counter]);
    expect(job.kept.map(({ rowNo, fields }) => [rowNo, fields])).toEqual([
      [2, ['status']],
      [3, ['tableIds']],
    ]);
  });

  it('ファイルの卓が使えない行でも、店舗の変更を残して更新しなかった項目を、失敗の理由と一緒に結果で返す', async () => {
    const kind = 'future_reservations';
    const store = await openStore();
    await importOnce(store, kind, FIRST);
    const { id } = await bookingOf(store, 'E-1');
    const job = await importWhile(
      store,
      kind,
      ['E-1,DAY,18:00,4,青木 花,090-6666-0001,個室,,T2,', FIRST[1]],
      () =>
        save(store, kind, {
          type: 'reservation.update',
          id,
          changes: { staffNote: '席の希望を確認済み' },
        }),
    );
    const row = await bookingOf(store, 'E-1');
    expect(row).toMatchObject({
      party_size: 4,
      staff_note: '席の希望を確認済み',
      reservation_tables: [{ table_id: store.tableIds[0] }],
    });
    expect(job).toMatchObject({
      status: 'done',
      failedRows: 1,
      failures: [{ rowNo: 2, code: 'table_occupied' }],
      keptRows: 1,
      kept: [
        {
          rowNo: 2,
          name: '青木 花',
          booking: { serviceDate: DATE, startMs: row.start_at.getTime() },
          fields: ['staffNote'],
        },
      ],
    });
  });

  it('#2405 取り込みで登録した顧客は、予約の電話番号を訂正した後に、訂正前の番号のまま残らない。店舗が登録した顧客は残る', async () => {
    const kind = 'future_reservations';
    const store = await openStore();
    const known = await api.db.guests.create({
      data: {
        organization_id: store.organizationId,
        name: '石田 進',
        phone_e164: '+819066660002',
      },
    });
    await importOnce(store, kind, FIRST);
    const imported = await bookingOf(store, 'E-1');
    expect(imported.guests?.phone_e164).toBe('+819066660001');
    expect((await bookingOf(store, 'E-2')).guest_id).toBe(known.id);
    const phones = { 'E-1': '+819066660011', 'E-2': '+819066660012' };
    for (const [externalId, guestPhoneE164] of Object.entries(phones)) {
      const { id } = await bookingOf(store, externalId);
      await save(store, kind, {
        type: 'reservation.update',
        id,
        changes: { guestPhoneE164 },
      });
    }
    const shown = await shownGuests(store);
    expect(
      shown.map(({ name, phone_e164 }) => `${name} ${phone_e164}`).sort(),
    ).toEqual([
      '石田 進 +819066660002',
      '石田 進 +819066660012',
      '青木 花 +819066660011',
    ]);
  });

  it('ファイルの卓が使えない行で結び付けなかった新しい顧客を、予約の無いまま一覧に残さない', async () => {
    const kind = 'future_reservations';
    const store = await openStore();
    await importOnce(store, kind, FIRST);
    const chosen = await api.db.guests.create({
      data: {
        organization_id: store.organizationId,
        name: '江口 実',
        phone_e164: '+819066660009',
      },
    });
    const { id } = await bookingOf(store, 'E-1');
    const job = await importWhile(
      store,
      kind,
      ['E-1,DAY,18:00,4,青木 花子,090-6666-0011,個室,,T2,', FIRST[1]],
      () =>
        save(store, kind, {
          type: 'reservation.update',
          id,
          changes: { guestId: chosen.id },
        }),
    );
    expect(await bookingOf(store, 'E-1')).toMatchObject({
      party_size: 4,
      guest_id: chosen.id,
      guest_name: '青木 花子',
    });
    expect((await shownGuests(store)).map(({ name }) => name)).toEqual([
      '江口 実',
      '石田 進',
    ]);
    expect(job).toMatchObject({
      failures: [{ rowNo: 2, code: 'table_occupied' }],
      keptRows: 1,
      kept: [{ rowNo: 2, fields: ['guestId'] }],
    });
  });

  it.each([
    ['', false],
    ['（断られた直後に接続が切れて、やり直したとき）', true],
  ])(
    '店舗の変更を残した結果、卓の変更だけになった行が断られたときも、更新しなかった項目を結果で返す%s',
    async (_, isCut) => {
      const kind = 'future_reservations';
      const store = await openStore();
      await importOnce(store, kind, FIRST);
      const { id } = await bookingOf(store, 'E-1');
      const writer = api.get(LedgerWriter);
      const write = writer.write.bind(writer);
      let cuts = isCut ? 1 : 0;
      jest.spyOn(writer, 'write').mockImplementation(async (input) => {
        const result = await write(input);
        if (result.outcome === 'rejected' && cuts > 0) {
          cuts -= 1;
          throw new Error('DB_LOST');
        }
        return result;
      });
      const job = await importWhile(
        store,
        kind,
        ['E-1,DAY,18:00,2,青木 花,090-6666-0001,個室,,T2,', FIRST[1]],
        () =>
          save(store, kind, {
            type: 'reservation.update',
            id,
            changes: { staffNote: '席の希望を確認済み' },
          }),
      );
      expect((await bookingOf(store, 'E-1')).staff_note).toBe(
        '席の希望を確認済み',
      );
      expect(job).toMatchObject({
        failedRows: 1,
        failures: [{ rowNo: 2, code: 'table_occupied' }],
        keptRows: 1,
        kept: [{ rowNo: 2, name: '青木 花', fields: ['staffNote'] }],
      });
      expect(cuts).toBe(0);
    },
  );

  it('店舗が削除した予約は更新せず、結び付けなかった新しい顧客を、予約の無いまま一覧に残さない', async () => {
    const kind = 'future_reservations';
    const store = await openStore();
    await importOnce(store, kind, FIRST);
    const { id } = await bookingOf(store, 'E-1');
    const job = await importWhile(
      store,
      kind,
      ['E-1,DAY,18:00,4,青木 花子,090-6666-0011,窓側,,T1,', FIRST[1]],
      () =>
        // 削除は、店長が行う
        save(
          store,
          kind,
          { type: 'reservation.action', id, action: 'delete' },
          store.manager,
        ),
    );
    expect(await bookingOf(store, 'E-1')).toMatchObject({
      status: 'deleted',
      party_size: 2,
      guest_name: '青木 花',
    });
    expect((await guestsOf(store)).map(({ name }) => name)).toEqual([
      '石田 進',
      '青木 花',
    ]);
    expect(job).toMatchObject({
      status: 'done',
      failures: [{ rowNo: 2, code: 'not_editable' }],
      keptRows: 1,
      kept: [
        { rowNo: 2, fields: ['partySize', 'guestName', 'guestPhoneE164'] },
      ],
    });
  });

  it('更新しなかった項目は、取り消しても店舗の変更のまま残る', async () => {
    const kind = 'future_reservations';
    const store = await openStore();
    await importOnce(store, kind, FIRST);
    const { id } = await bookingOf(store, 'E-1');
    const job = await importWhile(
      store,
      kind,
      ['E-1,DAY,18:00,4,青木 花,090-6666-0001,個室,,T1,', FIRST[1]],
      () =>
        save(store, kind, {
          type: 'reservation.update',
          id,
          changes: { partySize: 3 },
        }),
    );
    expect(await bookingOf(store, 'E-1')).toMatchObject({
      party_size: 3,
      staff_note: '個室',
    });
    await revert(store, job.id);
    expect(await bookingOf(store, 'E-1')).toMatchObject({
      party_size: 3,
      staff_note: '窓側',
    });
  });

  it('#2405 1. ファイルの卓が使えない行で更新した人数・メモも、取り消すと元に戻る', async () => {
    const kind = 'future_reservations';
    const store = await openStore();
    await importOnce(store, kind, FIRST);
    const planned = await preview(
      store,
      kind,
      fileOf(kind, 'E-1,DAY,18:00,4,青木 花,090-6666-0001,個室,,T2,', FIRST[1]),
    );
    const job = await run(store, planned.id, planned.data.planKey);
    expect(job.failures).toEqual([{ rowNo: 2, code: 'table_occupied' }]);
    expect(await bookingOf(store, 'E-1')).toMatchObject({
      party_size: 4,
      staff_note: '個室',
    });
    const { plan, job: reverted } = await revert(store, job.id);
    expect(await bookingOf(store, 'E-1')).toMatchObject({
      party_size: 2,
      staff_note: '窓側',
      reservation_tables: [{ table_id: store.tableIds[0] }],
    });
    expect(plan).toMatchObject({ restore: 1, keepEdited: 0 });
    expect(reverted).toMatchObject({ status: 'reverted', revertKeptRows: 0 });
  });

  it.each(['future_reservations', 'past_reservations'] as const)(
    '#2405 2. %s: 登録できなかった行の新しい顧客を、予約の無いまま一覧に残さない',
    async (kind) => {
      const store = await openStore();
      const course = await api.db.courses.create({
        data: {
          store_id: store.storeId,
          name: '季節の会席',
          price_amount: 5000,
        },
      });
      const planned = await preview(
        store,
        kind,
        csv(
          '予約番号,予約日,時間,人数,お名前,電話番号,コース,状況',
          `C-1,${DAYS[kind]},18:00,2,青木 花,090-6666-0001,季節の会席,`,
          `C-2,${DAYS[kind]},18:00,2,石田 進,090-6666-0002,,`,
        ),
      );
      expect(planned.data).toMatchObject({ newGuests: 2 });
      const runner = api.get(ImportRunner) as unknown as {
        step: (jobId: string, attempt: number) => Promise<void>;
      };
      const step = runner.step.bind(runner);
      jest.spyOn(runner, 'step').mockImplementationOnce(async (...args) => {
        await api.db.courses.delete({ where: { id: course.id } });
        return step(...args);
      });
      const job = await run(store, planned.id, planned.data.planKey);
      expect(job).toMatchObject({ status: 'done', failures: [{ rowNo: 2 }] });
      expect((await guestsOf(store)).map(({ name }) => name)).toEqual([
        '石田 進',
      ]);
    },
  );

  it.each(['future_reservations', 'past_reservations'] as const)(
    '#2405 12. %s: 取り消しの途中で店舗が変更した項目は、元に戻さずに結果で返す。操作した予約は削除しない',
    async (kind) => {
      const store = await openStore();
      await importOnce(store, kind, FIRST);
      const changed = await importOnce(store, kind, [
        'E-1,DAY,18:00,4,青木 花,090-6666-0001,個室,アレルギーの相談,T1,',
        FIRST[1],
        'E-3,DAY,18:00,2,江口 実,090-6666-0003,,,C1,',
        'E-4,DAY,20:00,2,大野 光,090-6666-0004,,,C1,',
      ]);
      const updated = await bookingOf(store, 'E-1');
      const added = await bookingOf(store, 'E-3');
      const { job } = await revertWhile(store, changed, async () => {
        await save(store, kind, {
          type: 'reservation.update',
          id: updated.id,
          changes: { staffNote: '席の希望を確認済み' },
        });
        await save(store, kind, {
          type: 'reservation.update',
          id: added.id,
          changes: { staffNote: '記念日' },
        });
      });
      expect(await bookingOf(store, 'E-1')).toMatchObject({
        party_size: 2,
        guest_request: null,
        staff_note: '席の希望を確認済み',
      });
      expect(await bookingOf(store, 'E-3')).toMatchObject({
        status: added.status,
        guest_name: '江口 実',
        staff_note: '記念日',
      });
      const removed = await api.db.reservations.findFirst({
        where: { store_id: store.storeId, external_id: 'E-4' },
      });
      expect(removed?.status ?? 'deleted').toBe('deleted');
      expect(job).toMatchObject({
        status: 'reverted',
        revertKeptRows: 2,
        revertKept: [
          {
            rowNo: 2,
            name: '青木 花',
            booking: { serviceDate: DAYS[kind] },
            fields: ['staffNote'],
          },
          { rowNo: 4, name: '江口 実', fields: [] },
        ],
      });
    },
  );

  it('#2405 12. 取り込みの後に店舗が移した卓は、取り消しても元の卓に戻さない', async () => {
    const kind = 'future_reservations';
    const store = await openStore();
    const counter = store.tableIds[2];
    await importOnce(store, kind, [FIRST[0]]);
    const changed = await importOnce(store, kind, [
      FIRST[0].replace('T1', 'T2').replace('窓側', '個室'),
    ]);
    const { id, reservation_tables: seats } = await bookingOf(store, 'E-1');
    expect(seats).toMatchObject([{ table_id: store.tableIds[1] }]);
    await save(store, kind, {
      type: 'seating.assign',
      reservationId: id,
      tableIds: [counter],
    });
    const { job } = await revert(store, changed);
    expect(await bookingOf(store, 'E-1')).toMatchObject({
      staff_note: '窓側',
      reservation_tables: [{ table_id: counter }],
    });
    expect(job.revertKept).toMatchObject([{ rowNo: 2, fields: ['tableIds'] }]);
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

describe('料理の取り込み', () => {
  const load = async (
    store: TestStore,
    text: string,
    menuChoices: PreviewImportInput['menuChoices'] = {},
  ) => {
    const planned = await preview(store, 'menus', text, {
      priceIncludesTax: true,
      menuChoices,
    });
    return {
      id: planned.id,
      summary: planned.data.summary,
      checks: planned.data.menuChecks.map(({ rowNo, reason, isHeld }) => [
        rowNo,
        reason,
        isHeld,
      ]),
      job: await run(store, planned.id, planned.data.planKey),
    };
  };
  const itemsOf = async (store: TestStore) =>
    (await readCatalog(store)).items.map((item) => [
      item.name,
      item.priceAmount,
      item.isPublished,
    ]);

  it('見出しごとに非公開で登録し、税込か税抜かを確認してから実行する。取り消すと、料理も見出しも削除する', async () => {
    const { store } = await openShop(api);
    await passSecondFactor(api, store.owner);
    const text = csv(
      'メニュー,カテゴリ,商品名,価格,説明',
      'ディナー,焼き物,焼き鳥 盛り合わせ,980,5 本',
      'ディナー,焼き物,手羽先,480,',
      'グランドメニュー,飲み物,生ビール,600,',
    );
    const asked = await preview(store, 'menus', text);
    expect(asked.data).toMatchObject({
      needsTaxAnswer: true,
      summary: { create: 3, isReady: false },
    });
    const { id, job } = await load(store, text);
    expect(job).toMatchObject({
      status: 'done',
      failures: [],
      unpublishedItems: 3,
    });
    const { sections, items } = await readCatalog(store);
    expect(sections.map((section) => section.name)).toEqual([
      '焼き物',
      '飲み物',
    ]);
    expect(items).toMatchObject([
      {
        name: '焼き鳥 盛り合わせ',
        sectionId: sections[0].id,
        priceAmount: 980,
        servingSlots: ['dinner'],
        isAlcohol: false,
        isPublished: false,
      },
      { name: '手羽先', servingSlots: ['dinner'], isPublished: false },
      {
        name: '生ビール',
        sectionId: sections[1].id,
        servingSlots: [],
        isAlcohol: true,
        isPublished: false,
      },
    ]);

    const again = await preview(store, 'menus', text, {
      priceIncludesTax: true,
    });
    expect(again.data.summary).toMatchObject({ create: 0, updated: 0 });
    await revert(store, id);
    expect(await readCatalog(store)).toMatchObject({ sections: [], items: [] });
  });

  it('公開中の料理に影響せず、店舗が登録した見出しと、変更した料理は取り消しても残る', async () => {
    const { store, restaurantId } = await openShop(api);
    await passSecondFactor(api, store.owner);
    const sectionId = await addSection(store, '定食');
    await newDish(store, { name: '唐揚げ定食', sectionId });
    const text = csv(
      '見出し,料理名,価格,公開',
      '定食,特製よせ鍋,980,公開',
      '定食,唐揚げ弁当,780,公開',
      '一品,季節の一皿,700,公開',
    );
    const { id, job } = await load(store, text);
    // 新しい料理は、内容を確認してから店舗が公開する
    expect(job).toMatchObject({ failures: [], unpublishedItems: 3 });
    expect(dishNames(await readDishes(api, restaurantId))).toEqual([
      '唐揚げ定食',
    ]);
    const { sections, items } = await readCatalog(store);
    expect(sections.map((section) => section.name)).toEqual(['定食', '一品']);
    expect(sections[0].id).toBe(sectionId);

    const edited = items.find((item) => item.name === '季節の一皿');
    await changeDish(store, edited?.id as string, { priceAmount: 800 });
    const { plan } = await revert(store, id);
    expect(plan).toMatchObject({ remove: 2, keepEdited: 1 });
    expect(await itemsOf(store)).toEqual([
      ['唐揚げ定食', 680, true],
      ['季節の一皿', 800, false],
    ]);
  });

  it('#2405 12・13. 取り込みと取り消しの途中で店舗が変更した項目は、上書きせずに残して結果で返す', async () => {
    const { store } = await openShop(api);
    await passSecondFactor(api, store.owner);
    const [dish] = await newDishes(store, [
      { name: '若鶏の唐揚げ', priceAmount: 680, description: '5 個' },
    ]);
    const runner = api.get(ImportRunner) as unknown as {
      step: (jobId: string, attempt: number) => Promise<void>;
    };
    const step = runner.step.bind(runner);
    const before = (work: () => Promise<unknown>) =>
      jest.spyOn(runner, 'step').mockImplementationOnce(async (...args) => {
        await work();
        return step(...args);
      });
    const text = csv(
      '商品番号,料理名,価格,説明',
      `${dish.id},若鶏の唐揚げ,780,6 個`,
      ',季節の一皿,700,',
    );
    before(() => changeDish(store, dish.id, { description: '大きめ' }));
    const { id, job } = await load(store, text);
    jest.restoreAllMocks();
    const named = async (name: string) =>
      (await readCatalog(store)).items.find((item) => item.name === name);
    expect(await named('若鶏の唐揚げ')).toMatchObject({
      priceAmount: 780,
      description: '大きめ',
    });
    expect(job).toMatchObject({
      keptRows: 1,
      kept: [{ name: '若鶏の唐揚げ', booking: null, fields: ['description'] }],
      unpublishedItems: 1,
    });
    const added = await named('季節の一皿');
    const { job: reverted } = await revertWhile(store, id, async () => {
      await changeDish(store, dish.id, { priceAmount: 800 });
      await changeDish(store, added!.id, { priceAmount: 750 });
    });
    expect(await named('若鶏の唐揚げ')).toMatchObject({ priceAmount: 800 });
    expect(await named('季節の一皿')).toMatchObject({ priceAmount: 750 });
    expect(
      reverted.revertKept.map(({ name, fields }) => [name, fields[0]]),
    ).toEqual([
      ['若鶏の唐揚げ', 'priceAmount'],
      ['季節の一皿', 'priceAmount'],
    ]);
  });

  it('公開へ変更する取り込みでも、料理の種類が未設定の料理は非公開のまま残し、件数を返す。変更の無い料理はそのまま残す', async () => {
    const { store } = await openShop(api);
    await passSecondFactor(api, store.owner);
    await newDishes(store, [
      { name: '若鶏の唐揚げ', isPublished: false },
      { name: '特製よせ鍋', dishCategoryId: null, isPublished: false },
      { name: '焼き鳥' },
    ]);
    const { job } = await load(
      store,
      csv(
        '料理名,価格,公開',
        '特製よせ鍋,980,公開',
        '若鶏の唐揚げ,780,公開',
        '焼き鳥,680,公開',
      ),
      { 2: 'update', 3: 'update' },
    );
    expect(job).toMatchObject({
      status: 'done',
      failures: [],
      unpublishedItems: 1,
    });
    expect(await itemsOf(store)).toEqual([
      ['若鶏の唐揚げ', 780, true],
      ['特製よせ鍋', 980, false],
      ['焼き鳥', 680, true],
    ]);
  });

  const pricesOf = async (store: TestStore) =>
    (await readCatalog(store)).items.map((item) => [
      item.name,
      item.lunchPriceAmount,
      item.priceAmount,
      item.servingSlots,
    ]);
  const HEAD = '見出し,料理名,提供の時間帯,価格';

  it('昼と夜に分けた表は、昼と夜の価格を持つ 1 件にまとめる。取り消すと、料理・昼の価格・見出しを元に戻す (番号 220・230)', async () => {
    const { store } = await openShop(api);
    await passSecondFactor(api, store.owner);
    const sectionId = await addSection(store, '一品');
    await newDish(store, { name: '冷奴', sectionId, servingSlots: ['dinner'] });
    const { id, summary, checks, job } = await load(
      store,
      csv(
        HEAD,
        '定食,唐揚げ,昼,800',
        '一品,唐揚げ,夜,900',
        '定食,刺身,昼,',
        '一品,刺身,夜,1200',
        '定食,冷奴,昼,300',
      ),
      { 5: 'new' },
    );
    expect(summary).toMatchObject({ create: 3, updated: 1, intoRow: 1 });
    expect(checks).toEqual([
      [3, 'section_differs', false],
      [6, 'section_differs', false],
    ]);
    expect(job).toMatchObject({ status: 'done', failures: [] });
    const both = ['lunch', 'dinner'];
    expect(await pricesOf(store)).toEqual([
      ['冷奴', 300, 680, both],
      ['唐揚げ', 800, 900, both],
      ['刺身', null, 1200, ['dinner']],
      ['刺身', null, null, ['lunch']],
    ]);
    await revert(store, id);
    expect(await pricesOf(store)).toEqual([['冷奴', null, 680, ['dinner']]]);
  });

  it('同じ料理名で価格が違う行は、店舗が選ぶまで登録せず、ほかの行は登録する (#2397)', async () => {
    const { store } = await openShop(api);
    await passSecondFactor(api, store.owner);
    const text = csv(
      '料理名,価格',
      '赤ワイン,800',
      '赤ワイン,4500',
      '枝豆,350',
    );
    const first = await load(store, text);
    expect(first.checks).toEqual([[3, 'same_name', true]]);
    expect(first.summary.skippedBy).toEqual({ needs_choice: 1 });
    expect(first.job).toMatchObject({ status: 'done', failures: [] });
    const shown = async () =>
      (await itemsOf(store)).map(([name, price]) => `${name} ${price}`).sort();
    expect(await shown()).toEqual(['枝豆 350', '赤ワイン 800']);
    await load(store, text, { 3: 'new' });
    expect(await shown()).toEqual([
      '枝豆 350',
      '赤ワイン 4500',
      '赤ワイン 800',
    ]);
  });

  it('同じ表を 2 人が同時に取り込んでも、料理は 2 倍にならない。後の人は確認し直し、登録済みになる (番号 270)', async () => {
    const { store } = await openShop(api);
    await passSecondFactor(api, store.owner);
    const text = csv(`${HEAD}（税込）`, ',唐揚げ,,800', ',枝豆,夜,350');
    const previews = [
      await preview(store, 'menus', text),
      await preview(store, 'menus', text),
    ];
    const start = ({ id, data }: (typeof previews)[number]) =>
      store.owner.call('post', store.path(`/imports/${id}/run`), {
        planKey: data.planKey,
        hasConfirmedRights: true,
      });
    const replies = await Promise.all(previews.map(start));
    expect(replies.map((reply) => reply.status).sort()).toEqual([200, 409]);
    const later = replies.findIndex((reply) => reply.status === 409);
    expect((await settle(store, previews[1 - later].id)).status).toBe('done');
    expect((await start(previews[later])).code).toBe('IMPORT_PLAN_CHANGED');
    const { data } = await preview(store, 'menus', text);
    expect(data.summary).toMatchObject({ create: 0, updated: 0, unchanged: 2 });
    expect(await pricesOf(store)).toHaveLength(2);
  });

  it('登録済みの料理と価格だけが違う行は、店舗が選ぶまで登録せず、ほかの行は登録する (番号 227・228・229・295・296)', async () => {
    const { store } = await openShop(api);
    await passSecondFactor(api, store.owner);
    await newDishes(store, [
      { name: '唐揚げ', priceAmount: 800 },
      { name: '刺身', priceAmount: 1200, lunchPriceAmount: 900 },
    ]);
    const text = csv(HEAD, ',唐揚げ,昼,700', ',刺身,夜,時価', ',枝豆,夜,350');
    const asked = await load(store, text);
    expect(asked.checks).toEqual([
      [2, 'price_differs', true],
      [3, 'one_slot_without_price', true],
    ]);
    expect(asked.summary).toMatchObject({ create: 1, isReady: true });
    expect(asked.job).toMatchObject({ status: 'done', failures: [] });
    const [sashimi, edamame] = [
      ['刺身', 900, 1200, []],
      ['枝豆', null, 350, ['dinner']],
    ];
    expect(await pricesOf(store)).toEqual([
      ['唐揚げ', null, 800, []],
      sashimi,
      edamame,
    ]);
    // 確認の画面で選んだ後の取り込み。昼の価格だけを変え、夜の価格は変えない
    const chosen = await load(store, text, { 2: 'lunch' });
    expect(chosen.summary).toMatchObject({ create: 0, updated: 1 });
    expect(await pricesOf(store)).toEqual([
      ['唐揚げ', 700, 800, []],
      sashimi,
      edamame,
    ]);
    // 取り込みの後に店舗が夜の価格を変えた料理は、取り消しても、昼と夜の価格の両方を残す
    const [karaage] = (await readCatalog(store)).items;
    await changeDish(store, karaage.id, { priceAmount: 850 });
    const { plan } = await revert(store, chosen.id);
    expect(plan).toMatchObject({ restore: 0, keepEdited: 1 });
    expect((await pricesOf(store))[0]).toEqual(['唐揚げ', 700, 850, []]);
  });

  it('同じ名前のサイズを昼と夜に分けた料理は、サイズの価格を変えても、それぞれの時間帯で選べる。件数が変わった表では、サイズを変えない', async () => {
    const { store } = await openShop(api);
    await passSecondFactor(api, store.owner);
    const size = (priceDelta: number, servingSlot: 'lunch' | 'dinner') => ({
      kind: 'size' as const,
      name: '大盛り',
      priceDelta,
      servingSlot,
    });
    const sizes = [size(100, 'lunch'), size(200, 'dinner')];
    await newDish(store, { name: '唐揚げ', priceAmount: 800, options: sizes });
    const sizesOf = async () => (await readCatalog(store)).items[0].options;
    const sheet = (text: string) =>
      csv('料理名,価格,サイズ別の価格', `唐揚げ,800,"${text}"`);
    const { id, job } = await load(
      store,
      sheet('大盛り 920円 / 大盛り 1020円'),
    );
    expect(job).toMatchObject({ status: 'done', failures: [] });
    expect(await sizesOf()).toEqual([size(120, 'lunch'), size(220, 'dinner')]);
    await revert(store, id);
    expect(await sizesOf()).toEqual(sizes);
    // #2397 取り込みで無くなったサイズも、取り消すと、取り込みの前の時間帯で戻る
    const replaced = await load(store, sheet('小盛り 700円'));
    expect(await sizesOf()).toMatchObject([
      { name: '小盛り', servingSlot: null },
    ]);
    await revert(store, replaced.id);
    expect(await sizesOf()).toEqual(sizes);
    const unclear = await load(store, sheet('大盛り 920円'));
    expect(unclear.summary).toMatchObject({ updated: 0, keptFields: 1 });
    expect(await sizesOf()).toEqual(sizes);
  });
});
