import type {
  ImportJobDetail,
  ImportPreview,
  ImportRevertPreview,
  ImportTarget,
  PreviewImportInput,
} from '@shared/contracts/imports';
import { guessColumns, readTable, toColumnMap } from '@shared/domain/import';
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
    );
    expect(summary).toMatchObject({ create: 3, updated: 1, intoRow: 1 });
    expect(checks).toEqual([
      [3, 'section_differs', false],
      [5, 'same_name', false],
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
});
