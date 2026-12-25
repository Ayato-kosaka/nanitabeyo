import { randomUUID } from 'node:crypto';
import type {
  ImportJobDetail,
  ImportPreview,
  ImportRevertPreview,
  ImportTarget,
  PreviewImportInput,
} from '@shared/contracts/imports';
import type { PublicMenus } from '@shared/contracts/menus';
import { guessColumns, readTable, toColumnMap } from '@shared/domain/import';
import { ImportRunner } from '../../src/v1/business/stores/imports/import-runner';
import { startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  createTestRestaurant,
  createTestStore,
  DATE,
  passSecondFactor,
  setPageVisibility,
  type TestMember,
  type TestStore,
} from './support/store';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
  await api.db.$executeRaw`
    INSERT INTO dish_categories (id, label_en, labels, image_url, tags)
    VALUES ('Q1', 'Karaage', '{"ja":"唐揚げ"}', '', '{}')`;
  await api.db.$executeRaw`
    INSERT INTO dish_category_variants (dish_category_id, surface_form) VALUES ('Q1', '唐揚げ')`;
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

describe('メニューの取り込み', () => {
  async function openLinkedStore() {
    const store = await openStore();
    const restaurantId = await createTestRestaurant(api, '取り込みの店舗');
    await api.db.stores.update({
      where: { id: store.storeId },
      data: {
        restaurant_id: restaurantId,
        verification_status: 'verified',
        verified_at: new Date(),
      },
    });
    await setPageVisibility(
      api,
      { storeId: store.storeId, restaurantId },
      true,
    );
    return { store, restaurantId };
  }
  async function createMenu(
    store: TestStore,
    name: string,
    items: readonly string[],
  ) {
    const menuId = randomUUID();
    const menu = await store.manager.call('post', store.path('/menus'), {
      id: menuId,
      name,
      kind: 'regular',
    });
    expect(menu.status).toBe(201);
    const added = await store.manager.call(
      'post',
      store.path(`/menus/${menuId}/items`),
      {
        items: items.map((item) => ({
          id: randomUUID(),
          name: item,
          priceAmount: 700,
          dishCategoryId: 'Q1',
        })),
      },
    );
    expect(added.status).toBe(201);
    return { menuId };
  }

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

  it('公開中・公開予約中のメニューへの追加は非公開で登録し、件数を結果に返す', async () => {
    const { store, restaurantId } = await openLinkedStore();
    const lunch = await createMenu(store, 'ランチ', ['唐揚げ定食']);
    const dinner = await createMenu(store, 'ディナー', ['唐揚げ']);
    const publish = (menuId: string, body: object = {}) =>
      store.manager.call('post', store.path(`/menus/${menuId}/publish`), body);
    expect((await publish(lunch.menuId)).status).toBe(200);
    expect(
      (
        await publish(dinner.menuId, {
          publishAtMs: Date.now() + 86_400_000,
        })
      ).status,
    ).toBe(200);

    const text = csv(
      'メニュー,カテゴリ,商品名,価格',
      'ランチ,定食,特製よせ鍋,980',
      'ランチ,定食,唐揚げ弁当,780',
      'ディナー,一品,本日のおすすめ,600',
      '新しいメニュー,一品,季節の一皿,700',
    );
    const planned = await preview(store, 'menus', text, {
      priceIncludesTax: true,
    });
    const job = await run(store, planned.id, planned.data.planKey);
    expect(job).toMatchObject({
      status: 'done',
      failures: [],
      hiddenItems: 3,
    });
    const hiddenOf = async () =>
      Object.fromEntries(
        (
          await api.db.restaurant_menu_items.findMany({
            where: {
              restaurant_menus: { owner_store_id: store.storeId },
              deleted_at: null,
            },
            select: { name: true, is_hidden: true },
          })
        ).map((row) => [row.name, row.is_hidden]),
      );
    const registered = {
      唐揚げ定食: false,
      唐揚げ: false,
      特製よせ鍋: true,
      唐揚げ弁当: true,
      本日のおすすめ: true,
      // 新しいメニューは、メニューごと非公開
      季節の一皿: false,
    };
    expect(await hiddenOf()).toEqual(registered);
    const visible = async () =>
      (
        await api.caller({
          authorization: `Bearer ${createTestUser({ isAnonymous: true }).token}`,
        })<PublicMenus>('get', `/v1/restaurants/${restaurantId}/menus`)
      ).data.menus.flatMap((menu) =>
        menu.sections.flatMap((section) =>
          section.items.map((item) => item.name),
        ),
      );
    expect(await visible()).toEqual(['唐揚げ定食']);

    // 同じファイルを再度取り込んでも、公開にはならない
    const again = await preview(store, 'menus', text, {
      priceIncludesTax: true,
    });
    expect(again.data.summary).toMatchObject({ create: 0, updated: 0 });
    // 店舗が変更していないため、取り消すと削除される
    const { plan } = await revert(store, planned.id);
    expect(plan).toMatchObject({ remove: 4, keepEdited: 0 });
    expect(await hiddenOf()).toEqual({ 唐揚げ定食: false, 唐揚げ: false });
  });

  it('表示に変更する取り込みでも、料理カテゴリーの無い品目は、公開中のメニューで非表示のまま残す', async () => {
    const { store } = await openLinkedStore();
    const { menuId } = await createMenu(store, 'ランチ', ['唐揚げ定食']);
    const file = (hidden: string) =>
      csv(
        'メニュー,商品名,価格,非表示',
        `ランチ,特製よせ鍋,980,${hidden}`,
        `ランチ,若鶏の唐揚げ,780,${hidden}`,
      );
    const load = async (text: string) => {
      const planned = await preview(store, 'menus', text, {
        priceIncludesTax: true,
      });
      return run(store, planned.id, planned.data.planKey);
    };
    expect(await load(file('はい'))).toMatchObject({ hiddenItems: 0 });
    const publish = await store.manager.call(
      'post',
      store.path(`/menus/${menuId}/publish`),
      {},
    );
    expect(publish.status).toBe(200);
    expect(await load(file('いいえ'))).toMatchObject({
      status: 'done',
      failures: [],
      hiddenItems: 1,
    });
    const rows = await api.db.restaurant_menu_items.findMany({
      where: { menu_id: menuId, name: { not: '唐揚げ定食' } },
      orderBy: { name: 'asc' },
      select: { name: true, is_hidden: true, dish_category_id: true },
    });
    expect(rows).toEqual(
      expect.arrayContaining([
        { name: '若鶏の唐揚げ', is_hidden: false, dish_category_id: 'Q1' },
        { name: '特製よせ鍋', is_hidden: true, dish_category_id: null },
      ]),
    );
  });
});
