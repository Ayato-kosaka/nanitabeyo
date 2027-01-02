import { randomUUID } from 'node:crypto';
import type {
  CategorySuggestion,
  DeletedItem,
  ItemsResult,
  MenuCatalog,
} from '@shared/contracts/menus';
import type { CourseList, StoreCourse } from '@shared/contracts/courses';
import type { ChangesPage } from '@shared/contracts/ledger';
import { addDays, dayOfWeek } from '@shared/domain/serviceDate';
import { startTestApi, type TestApi } from './support/api';
import {
  addDishes,
  addSection,
  changeDish,
  createTestCategories,
  dishNames,
  newDish,
  newDishes,
  openShop,
  readCatalog,
  readDishes,
  visitorOf,
} from './support/menu';
import {
  createTestRestaurant,
  createTestStore,
  DATE,
  type TestStore,
} from './support/store';

let api: TestApi;
let store: TestStore;
let restaurantId: string;
const visitor = () => visitorOf(api);
const names = (items: readonly { name: string }[]) =>
  items.map((item) => item.name);
const day = (offset: number) =>
  addDays(new Date().toISOString().slice(0, 10), offset);

beforeAll(async () => {
  api = await startTestApi();
  await createTestCategories(api);
  ({ store, restaurantId } = await openShop(api));
});
afterAll(() => api.close());

describe('料理を登録し、お客様に表示する', () => {
  it('公開するまで表示されず、公開すると見出しの順に、税込の価格で表示される', async () => {
    const fried = await addSection(store, '揚げ物');
    const [karaage, beer] = await newDishes(store, [
      {
        sectionId: fried,
        priceAmount: 680,
        takeoutPriceAmount: 700,
        priceIncludesTax: false,
        options: [{ kind: 'size', name: '大', priceDelta: 200 }],
        translations: { en: { name: 'Fried chicken', description: '' } },
        isPublished: false,
      },
      {
        name: '生ビール',
        priceAmount: null,
        priceNote: '時価',
        isAlcohol: true,
        dishCategoryId: 'Q3',
        isPublished: false,
      },
    ]);
    expect([karaage.isPublished, karaage.dishCategory]).toEqual([
      false,
      { id: 'Q1', name: '唐揚げ' },
    ]);
    const before = await readDishes(api, restaurantId);
    expect(before).toEqual({ cards: [], priceList: [], filters: [] });

    const published = await store.manager.call<ItemsResult>(
      'patch',
      store.path('/menu-items'),
      {
        items: [karaage, beer].map(({ id }) => ({
          id,
          set: { isPublished: true },
        })),
      },
    );
    expect(published.data.items.every((item) => item.isPublished)).toBe(true);

    // 写真も投稿も無い料理は、価格の一覧に表示する。見出しの無い料理が先頭になる
    const { cards, priceList, filters } = await readDishes(api, restaurantId);
    expect(cards).toEqual([]);
    expect(filters).toEqual(['drink']);
    expect(priceList.map((group) => group.name)).toEqual([null, '揚げ物']);
    expect(priceList[0].dishes).toMatchObject([
      {
        name: '生ビール',
        price: { amount: null, note: '時価' },
        isDrink: true,
        allergens: { status: 'unchecked' },
      },
    ]);
    // 店内は 10%、持ち帰りは軽減税率。税率は日付で変わるため、店内より高くならないことだけを確かめる
    const [dish] = priceList[1].dishes;
    expect(dish).toMatchObject({
      name: '鶏の唐揚げ',
      // サイズによって価格が異なる場合は、最も低い価格に «〜» を付ける
      price: { amount: 748, isFrom: true },
      options: [{ name: '大', priceDelta: 220 }],
    });
    expect(dish.takeoutPrice).toBeGreaterThan(700);
    expect(dish.takeoutPrice).toBeLessThan(770);
    expect(
      dishNames(await readDishes(api, restaurantId, '?lang=en-US')),
    ).toEqual(['生ビール', 'Fried chicken']);
  });

  it('掲載期間の外・非公開・削除の料理は表示しない。売り切れの料理は «売り切れ» として表示する', async () => {
    const { store, restaurantId } = await openShop(api);
    const rows = await newDishes(store, [
      { name: '通年' },
      { name: '開始前', listedFrom: day(3), listedUntil: day(30) },
      { name: '終了後', listedUntil: day(-3) },
      { name: '期間中', listedFrom: day(-3), listedUntil: day(3) },
      { name: '非公開', isPublished: false },
      { name: '売り切れ' },
      { name: '削除' },
    ]);
    const soldOut = await store.staff.call(
      'post',
      store.path('/menu-items/stock'),
      { itemIds: [rows[5].id], state: 'today' },
    );
    expect(soldOut.status).toBe(200);
    await changeDish(store, rows[6].id, { isDeleted: true });
    const shown = await readDishes(api, restaurantId);
    expect(dishNames(shown)).toEqual(['通年', '期間中', '売り切れ']);
    expect(
      shown.priceList[0].dishes.map((dish) => [
        dish.isSoldOut,
        dish.listedUntil,
      ]),
    ).toEqual([
      [false, null],
      [false, day(3)],
      [true, null],
    ]);
  });

  it('提供の時間帯が 2 種類以上ある店舗では、ランチとディナーで絞り込める', async () => {
    const { store, restaurantId } = await openShop(api);
    const [set] = await newDishes(store, [
      { name: '定食', servingSlots: ['lunch'] },
    ]);
    expect((await readDishes(api, restaurantId)).filters).toEqual([]);
    await newDishes(store, [
      { name: '鍋', servingSlots: ['dinner'] },
      { name: '漬物' },
    ]);
    const { filters, priceList } = await readDishes(api, restaurantId);
    expect(filters).toEqual(['lunch', 'dinner']);
    expect(priceList[0].dishes.map((dish) => dish.servingSlots)).toEqual([
      ['lunch'],
      ['dinner'],
      [],
    ]);
    await changeDish(store, set.id, { servingSlots: ['lunch', 'dinner'] });
    expect((await readCatalog(store)).items[0].servingSlots).toEqual([
      'lunch',
      'dinner',
    ]);
  });

  it('店舗認証の前は、公開中の料理もお客様に表示しない。結び付いていない店舗では登録できない', async () => {
    const pending = await openShop(api, false);
    await newDish(pending.store);
    expect(await readCatalog(pending.store)).toMatchObject({
      canPublish: false,
      isLinked: true,
    });
    expect(dishNames(await readDishes(api, pending.restaurantId))).toEqual([]);

    const practice = await createTestStore(api, { isDemo: true });
    expect((await addDishes(practice, [{}])).code).toBe('STORE_NOT_LINKED');
    expect(await readCatalog(practice)).toMatchObject({
      sections: [],
      items: [],
      isLinked: false,
    });
  });

  it('公開には料理の種類が必要。料理名からの推定は候補だけで、登録しない', async () => {
    const { store } = await openShop(api);
    const refused = await addDishes(store, [{ dishCategoryId: null }]);
    expect([refused.status, refused.code]).toEqual([
      422,
      'MENU_NEEDS_CATEGORY',
    ]);
    expect((await readCatalog(store)).items).toEqual([]);

    const draft = await newDish(store, {
      name: '若鶏の唐揚げ',
      dishCategoryId: null,
      isPublished: false,
    });
    expect(draft.dishCategory).toBeNull();
    const { data } = await store.manager.call<CategorySuggestion[]>(
      'post',
      store.path('/dish-categories/suggestions'),
      { names: ['若鶏の唐揚げ', '本日のおすすめ'] },
    );
    expect(data).toEqual([
      { name: '若鶏の唐揚げ', category: { id: 'Q1', name: '唐揚げ' } },
    ]);
    const publish = await changeDish(store, draft.id, { isPublished: true });
    expect(publish.code).toBe('MENU_NEEDS_CATEGORY');
    expect(publish.body).toMatchObject({ details: { itemIds: [draft.id] } });
    const chosen = await changeDish(store, draft.id, {
      isPublished: true,
      dishCategoryId: 'Q1',
    });
    expect(chosen.status).toBe(200);
    // 公開中の料理から、種類を外せない
    expect(
      (await changeDish(store, draft.id, { dishCategoryId: null })).code,
    ).toBe('MENU_NEEDS_CATEGORY');
    expect(
      (await changeDish(store, draft.id, { dishCategoryId: 'Q404' })).status,
    ).toBe(404);
  });
});

describe('料理の変更', () => {
  it('選択した料理をまとめて変更でき、1 件でも古い場合は 1 件も変更しない', async () => {
    const { store } = await openShop(api);
    const rows = await newDishes(
      store,
      ['一', '二', '三'].map((name) => ({ name })),
    );
    const bulk = await store.manager.call<ItemsResult>(
      'patch',
      store.path('/menu-items'),
      {
        items: rows.map(({ id }, index) => ({
          id,
          lockNo: 0,
          set: {
            priceAmount: 1100 + index,
            labels: ['spicy'],
            listedUntil: day(30),
          },
        })),
      },
    );
    expect(bulk.status).toBe(200);
    expect(bulk.data.items.map((item) => item.priceAmount)).toEqual([
      1100, 1101, 1102,
    ]);
    const stale = await store.manager.call('patch', store.path('/menu-items'), {
      items: [
        { id: rows[0].id, lockNo: 1, set: { name: '一（新）' } },
        { id: rows[1].id, lockNo: 0, set: { name: '二（新）' } },
      ],
    });
    expect([stale.status, stale.code]).toEqual([409, 'EDITED_BY_OTHERS']);
    // 開始日だけの変更でも、保存済みの終了日より後にはできない
    const reversed = await changeDish(store, rows[0].id, {
      listedFrom: day(31),
    });
    expect([reversed.status, reversed.code]).toEqual([400, 'VALIDATION_ERROR']);
    const { items } = await readCatalog(store);
    expect(names(items)).toEqual(['一', '二', '三']);
  });

  it('売り切れはスタッフが操作でき、店長が編集中の保存を拒否しない', async () => {
    const { store } = await openShop(api);
    const { id } = await newDish(store, { name: '刺身' });
    const soldOut = await store.staff.call<ItemsResult>(
      'post',
      store.path('/menu-items/stock'),
      { itemIds: [id], state: 'today' },
    );
    expect(soldOut.data.items[0].stock).toBe('today');
    const saved = await store.manager.call<ItemsResult>(
      'patch',
      store.path('/menu-items'),
      { items: [{ id, lockNo: 0, set: { priceAmount: 1200 } }] },
    );
    expect(saved.data.items[0]).toMatchObject({
      priceAmount: 1200,
      stock: 'today',
    });
    // «本日のみ» は、翌営業日に自動で解除される
    await api.db.restaurant_menu_items.update({
      where: { id },
      data: {
        lunch_sold_out_on: new Date(Date.now() - 3 * 86_400_000),
        dinner_sold_out_on: new Date(Date.now() - 3 * 86_400_000),
      },
    });
    expect((await readCatalog(store)).items[0].stock).toBe('available');
    // スタッフは一覧を表示できるが、売り切れのほかは変更できない
    const list = await store.staff.call<MenuCatalog>(
      'get',
      store.path('/menu-items'),
    );
    expect(list.data.items).toHaveLength(1);
    const refused = await store.staff.call('patch', store.path('/menu-items'), {
      items: [{ id, set: { priceAmount: 1 } }],
    });
    expect(refused.code).toBe('PERMISSION_DENIED');
  });

  it('アレルギーは «未確認» と «使用なし» を区別し、矛盾する組み合わせを拒否する', async () => {
    const { id } = await newDish(store, { name: 'えび天' });
    const none = await changeDish(store, id, {
      allergenStatus: 'none',
      allergens: [],
      mayContain: [],
    });
    expect(none.data.items[0].allergenCheckedMs).not.toBeNull();
    const listed = await changeDish(store, id, {
      allergenStatus: 'listed',
      allergens: ['shrimp', 'wheat'],
      mayContain: ['crab'],
    });
    expect(listed.data.items[0]).toMatchObject({
      allergens: ['shrimp', 'wheat'],
      mayContain: ['crab'],
    });
    for (const broken of [
      { allergenStatus: 'none', allergens: ['shrimp'], mayContain: [] },
      { allergenStatus: 'listed', allergens: [], mayContain: [] },
      { allergens: ['shrimp'] },
      { allergenStatus: 'listed', allergens: ['なにか'], mayContain: [] },
    ])
      expect((await changeDish(store, id, broken)).code).toBe(
        'VALIDATION_ERROR',
      );
  });

  it('並べ替えと見出しの移動が 1 回で決まる。見出しを削除しても、料理は残る', async () => {
    const { store } = await openShop(api);
    const [a, b, c] = await newDishes(
      store,
      ['a', 'b', 'c'].map((name) => ({ name })),
    );
    const first = await addSection(store, '一品');
    const second = await addSection(store, '焼き物');
    const moved = await store.manager.call(
      'put',
      store.path('/menu-items/layout'),
      {
        sectionIds: [second, first],
        groups: [
          { sectionId: second, itemIds: [c.id, a.id] },
          { sectionId: null, itemIds: [b.id] },
        ],
      },
    );
    expect(moved.status).toBe(204);
    const { sections, items } = await readCatalog(store);
    expect(names(sections)).toEqual(['焼き物', '一品']);
    expect(items.map((item) => [item.name, item.sectionId])).toEqual([
      ['b', null],
      ['c', second],
      ['a', second],
    ]);

    // 同じ名前の見出しは登録できない。翻訳は一般向けの表示に使う
    const same = await store.manager.call(
      'post',
      store.path('/menu-sections'),
      { id: randomUUID(), name: '一品' },
    );
    expect([same.status, same.code]).toEqual([409, 'SECTION_NAME_TAKEN']);
    const renamed = await store.manager.call(
      'patch',
      store.path(`/menu-sections/${second}`),
      { name: '串焼き', translations: { en: { name: 'Skewers' } } },
    );
    expect(renamed.status).toBe(200);

    const removed = await store.manager.call(
      'delete',
      store.path(`/menu-sections/${second}`),
    );
    expect(removed.status).toBe(204);
    const after = await readCatalog(store);
    expect(names(after.sections)).toEqual(['一品']);
    expect(after.items.map((item) => item.sectionId)).toEqual([
      null,
      null,
      null,
    ]);
  });

  it('削除した料理は 30 日以内なら復元できる。復元した料理は非公開になる', async () => {
    const { store, restaurantId } = await openShop(api);
    const { id } = await newDish(store);
    const { data } = await changeDish(store, id, { isDeleted: true });
    expect(data.items).toEqual([]);
    const deleted = await store.manager.call<DeletedItem[]>(
      'get',
      store.path('/menu-items/deleted'),
    );
    expect(deleted.data).toMatchObject([{ id, name: '鶏の唐揚げ' }]);
    // 削除した料理は、復元するまで変更できない
    expect((await changeDish(store, id, { priceAmount: 1 })).status).toBe(404);

    const restored = await changeDish(store, id, { isDeleted: false });
    expect(restored.data.items[0].isPublished).toBe(false);
    expect(dishNames(await readDishes(api, restaurantId))).toEqual([]);
    // 直後の取り消しは、復元と公開を同時に送る
    await changeDish(store, id, { isDeleted: true });
    const undone = await changeDish(store, id, {
      isDeleted: false,
      isPublished: true,
    });
    expect(undone.data.items[0].isPublished).toBe(true);
    expect(dishNames(await readDishes(api, restaurantId))).toEqual([
      '鶏の唐揚げ',
    ]);
  });

  it('POS の商品と料理の対応は、料理の変更・削除・取り消しの後も残る (番号 12・82・84・138)', async () => {
    const { store } = await openShop(api);
    const { id } = await newDish(store);
    const connection = await api.db.channel_connections.create({
      data: { store_id: store.storeId, kind: 'pos', adapter: 'mock-pos' },
    });
    // 並と大が別の商品でも、1 つの料理に対応する
    await api.db.channel_mappings.createMany({
      data: ['P1', 'P2'].map((externalId) => ({
        connection_id: connection.id,
        kind: 'menu_item',
        external_id: externalId,
        internal_id: id,
        mapped_by: 'manual',
      })),
    });
    for (const set of [
      { servingSlots: ['dinner'] },
      { servingSlots: [] },
      { isDeleted: true },
      { isDeleted: false },
    ]) {
      expect((await changeDish(store, id, set)).status).toBe(200);
      expect(
        await api.db.channel_mappings.count({
          where: { connection_id: connection.id, internal_id: id },
        }),
      ).toBe(2);
    }
  });

  it('複製は、サイズ・翻訳まで同じ非公開の料理になり、元の料理の直後に入る', async () => {
    const { store } = await openShop(api);
    const [source] = await newDishes(store, [
      {
        name: '丼',
        options: [{ kind: 'size', name: '小', priceDelta: -100 }],
        translations: { en: { name: 'Rice bowl' } },
      },
      { name: '汁物' },
    ]);
    const copyId = randomUUID();
    const input = { items: [{ sourceId: source.id, id: copyId }] };
    const copy = () =>
      store.manager.call<ItemsResult>(
        'post',
        store.path('/menu-items/copy'),
        input,
      );
    const { status, data } = await copy();
    expect(status).toBe(201);
    expect(data.items).toMatchObject([
      {
        id: copyId,
        name: '丼',
        isPublished: false,
        options: [{ name: '小', priceDelta: -100 }],
        translations: { en: { name: 'Rice bowl' } },
      },
    ]);
    // 再送しても、2 件にならない
    await copy();
    await changeDish(store, copyId, { priceAmount: 5 });
    const { items } = await readCatalog(store);
    expect(items.map((item) => [item.name, item.priceAmount])).toEqual([
      ['丼', 680],
      ['丼', 5],
      ['汁物', 680],
    ]);
  });

  // #2397 登録は完了したが、応答を受信できなかった画面が、内容を修正して同じ ID で送信し直す
  describe('登録の送信し直し', () => {
    const resend = (items: readonly object[]) =>
      store.manager.call<ItemsResult>('post', store.path('/menu-items'), {
        items,
      });
    const FIRST = {
      name: '天丼',
      priceAmount: 1200,
      lunchPriceAmount: 900,
      description: '海老 2 本',
      dishCategoryId: 'Q1',
      options: [{ kind: 'size', name: '大盛', priceDelta: 200 }],
    };

    it('修正した内容が保存され、入力を消した項目は指定なしになる。料理は増えない', async () => {
      const [first, second] = [randomUUID(), randomUUID()];
      expect((await resend([{ ...FIRST, id: first }])).status).toBe(201);
      const corrected = {
        id: first,
        name: '特製天丼',
        priceAmount: 1300,
        dishCategoryId: 'Q3',
        isPublished: true,
      };
      const reply = await resend([
        corrected,
        { ...FIRST, id: second, name: 'かき揚げ丼' },
      ]);
      expect([reply.status, reply.data.registeredIds]).toEqual([
        201,
        undefined,
      ]);
      const saved = {
        name: '特製天丼',
        priceAmount: 1300,
        lunchPriceAmount: null,
        description: null,
        isPublished: true,
        dishCategory: { id: 'Q3' },
        options: [],
      };
      expect(reply.data.items).toMatchObject([saved, { name: 'かき揚げ丼' }]);
      // 応答を続けて受信できなくても、何度でも送信し直せる
      const third = await resend([{ ...corrected, priceAmount: 1400 }]);
      expect([third.data.registeredIds, third.data.items]).toMatchObject([
        undefined,
        [{ ...saved, priceAmount: 1400 }],
      ]);
      const { items } = await readCatalog(store);
      expect(items.filter(({ id }) => id === first)).toMatchObject([
        { ...saved, priceAmount: 1400 },
      ]);
    });

    it('登録した後に変更または削除された料理は、上書きせずに、登録済みであることを返す', async () => {
      const [changed, deleted] = [randomUUID(), randomUUID()];
      const items = [changed, deleted].map((id) => ({ ...FIRST, id }));
      expect((await resend(items)).status).toBe(201);
      await changeDish(store, changed, { priceAmount: 1500 });
      await changeDish(store, deleted, { isDeleted: true });
      const reply = await resend(
        items.map((item) => ({ ...item, name: '特製天丼' })),
      );
      expect(reply.status).toBe(201);
      expect([...(reply.data.registeredIds ?? [])].sort()).toEqual(
        [changed, deleted].sort(),
      );
      expect(reply.data.items).toMatchObject([
        { id: changed, name: '天丼', priceAmount: 1500 },
      ]);
    });
  });

  it('ほかの店舗の料理と見出しは変更できない', async () => {
    const other = await openShop(api);
    const { id } = await newDish(other.store, { name: 'ほかの店舗の料理' });
    const section = await addSection(other.store, 'ほかの店舗の見出し');
    const mine = await newDish(store, { name: '自店舗の料理' });
    for (const [method, path, body] of [
      ['patch', '/menu-items', { items: [{ id, set: { name: 'x' } }] }],
      [
        'patch',
        '/menu-items',
        { items: [{ id: mine.id, set: { sectionId: section } }] },
      ],
      ['post', '/menu-items/stock', { itemIds: [id], state: 'today' }],
      [
        'post',
        '/menu-items/copy',
        { items: [{ sourceId: id, id: randomUUID() }] },
      ],
      ['patch', `/menu-sections/${section}`, { name: 'x' }],
      ['delete', `/menu-sections/${section}`, undefined],
      ['get', `/menu-items/${id}/posts`, undefined],
    ] as const) {
      const reply = await store.manager.call(method, store.path(path), body);
      expect([path, reply.status]).toEqual([path, 404]);
    }
  });

  it('料理 200 件を、少ない問い合わせで返す', async () => {
    const { store } = await openShop(api);
    await newDishes(
      store,
      Array.from({ length: 200 }, (_, index) => ({ name: `料理${index}` })),
    );
    const startedAt = performance.now();
    const { items } = await readCatalog(store);
    expect(items).toHaveLength(200);
    expect(items[199].name).toBe('料理199');
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });

  it('操作の履歴に、料理名・件数・変更した項目が残る', async () => {
    const { store } = await openShop(api);
    const [a, b] = await newDishes(store, [
      { name: '刺身' },
      { name: '焼き魚' },
    ]);
    await changeDish(store, a.id, { priceAmount: 900, isPublished: false });
    await store.manager.call('patch', store.path('/menu-items'), {
      items: [a, b].map(({ id }) => ({ id, set: { isDeleted: true } })),
    });
    const rows = await api.db.audit_logs.findMany({
      where: { store_id: store.storeId, target_type: 'menu_item' },
      orderBy: { created_at: 'asc' },
      select: { action: true, target_id: true, detail: true },
    });
    expect(rows).toHaveLength(4);
    expect(rows).toEqual(
      expect.arrayContaining([
        {
          action: 'menu_item.created',
          target_id: null,
          detail: expect.objectContaining({ dishCount: 2 }),
        },
        {
          action: 'menu_item.unpublished',
          target_id: a.id,
          detail: expect.objectContaining({ dishCount: 1 }),
        },
        {
          action: 'menu_item.changed',
          target_id: a.id,
          detail: expect.objectContaining({ fields: ['priceAmount'] }),
        },
        {
          action: 'menu_item.deleted',
          target_id: null,
          detail: expect.objectContaining({ dishCount: 2 }),
        },
      ]),
    );
  });
});

describe('店舗ページの API', () => {
  it('店舗が無ければ 404。店舗向けの登録が無い店舗では空を返す', async () => {
    const missing = await visitor()(
      'get',
      `/v1/restaurants/${randomUUID()}/dishes`,
    );
    expect(missing.status).toBe(404);
    const plain = await createTestRestaurant(api, '登録の無い店舗');
    for (const [name, empty] of [
      ['dishes', { cards: [], priceList: [], filters: [] }],
      ['photos', { cover: null, photos: [] }],
      ['news', []],
      ['videos', []],
    ] as const) {
      const reply = await visitor()('get', `/v1/restaurants/${plain}/${name}`);
      expect([name, reply.data]).toEqual([name, empty]);
    }
  });

  it('掲載期間の過ぎたお知らせと、下書きのお知らせは表示しない', async () => {
    const news = (title: string, endsInHours: number, isPublished = true) =>
      api.db.restaurant_news.create({
        data: {
          restaurant_id: restaurantId,
          owner_store_id: store.storeId,
          title,
          starts_at: new Date(Date.now() - 48 * 3600_000),
          ends_at: new Date(Date.now() + endsInHours * 3600_000),
          is_published: isPublished,
          created_by: store.manager.userId,
          translations: { en: { title: 'Now' } },
        },
      });
    await news('いま', 24);
    await news('終わった', -1);
    await news('下書き', 24, false);
    const reply = await visitor()(
      'get',
      `/v1/restaurants/${restaurantId}/news`,
    );
    expect(reply.data.map((row: { title: string }) => row.title)).toEqual([
      'いま',
    ]);
    const english = await visitor()(
      'get',
      `/v1/restaurants/${restaurantId}/news?lang=en`,
    );
    expect(english.data[0].title).toBe('Now');
  });
});

describe('コース', () => {
  // #2397 登録は完了したが、応答を受信できなかった画面が、内容を修正して同じ ID で送信し直す
  it('登録を送信し直すと、修正した内容が保存される。登録した後に変更されていれば、上書きせずに断る', async () => {
    const id = randomUUID();
    const send = (name: string, priceAmount: number) =>
      store.manager.call<StoreCourse>('post', store.path('/courses'), {
        id,
        name,
        priceAmount,
      });
    expect((await send('冬のコース', 5000)).status).toBe(201);
    const again = await send('冬の会席コース', 5500);
    expect(again.status).toBe(201);
    expect(again.data).toMatchObject({
      name: '冬の会席コース',
      priceAmount: 5500,
    });
    expect((await send('冬の会席コース', 5500)).status).toBe(201);
    const { status } = await store.manager.call(
      'patch',
      store.path(`/courses/${id}`),
      { lockNo: again.data.lockNo, description: '冬の味覚' },
    );
    expect(status).toBe(200);
    const refused = await send('別の名前', 1);
    expect([refused.status, refused.code]).toEqual([409, 'ALREADY_REGISTERED']);
    const list = await store.manager.call<CourseList>(
      'get',
      store.path('/courses'),
    );
    expect(list.data.courses.find((course) => course.id === id)).toMatchObject({
      name: '冬の会席コース',
      priceAmount: 5500,
    });
  });

  it('作る・直す・止めるが台帳の端末に伝わり、予約に使われたものは消せない', async () => {
    // 予約する日（今日 + 7）がどの曜日でも通るように
    const days = [0, 1, 2]
      .map((ahead) => dayOfWeek(addDays(DATE, ahead)))
      .sort();
    const id = randomUUID();
    const seq = (await store.readLedger()).seq;
    const created = await store.manager.call<StoreCourse>(
      'post',
      store.path('/courses'),
      {
        id,
        name: '季節のコース',
        priceAmount: 6000,
        durationMinutes: 120,
        minParty: 2,
        cutoffDays: 1,
        cutoffMinute: 1260,
        servicePeriodIds: [store.servicePeriodId],
        seatTypeIds: [store.seatTypeId],
        daysOfWeek: [...days].reverse().concat(days),
      },
    );
    expect(created.status).toBe(201);
    expect(created.data).toMatchObject({
      minParty: 2,
      maxParty: 100,
      daysOfWeek: days,
      isActive: true,
      upcomingCount: 0,
      payment: null,
    });
    const changes = await store.manager.call<ChangesPage>(
      'get',
      store.path(`/changes?since=${seq}`),
    );
    expect(changes.data).toEqual({ reset: true });
    expect(
      Object.values((await store.readLedger()).courses).map(
        (course) => course.name,
      ),
    ).toContain('季節のコース');

    const reserved = await store.manager.call(
      'post',
      store.path('/mutations'),
      store.mutation(
        store.newReservation({ courses: [{ courseId: id, quantity: 2 }] }),
      ),
    );
    expect(reserved.data.results[0]).toMatchObject({ outcome: 'applied' });

    const order = await store.manager.call(
      'patch',
      store.path(`/courses/${id}`),
      {
        lockNo: 0,
        maxParty: 1,
      },
    );
    expect(order.code).toBe('VALIDATION_ERROR');
    const stopped = await store.manager.call<StoreCourse>(
      'patch',
      store.path(`/courses/${id}`),
      { lockNo: 0, isActive: false },
    );
    expect(stopped.data).toMatchObject({ isActive: false, lockNo: 1 });
    const stale = await store.manager.call(
      'patch',
      store.path(`/courses/${id}`),
      { lockNo: 0, name: 'x' },
    );
    expect(stale.code).toBe('EDITED_BY_OTHERS');

    const copy = await store.manager.call<StoreCourse>(
      'post',
      store.path(`/courses/${id}/copy`),
    );
    expect(copy.data).toMatchObject({
      name: '季節のコース（写し）',
      isActive: false,
      cutoffMinute: 1260,
    });

    const list = await store.manager.call<CourseList>(
      'get',
      store.path('/courses'),
    );
    expect(
      list.data.courses.find((course) => course.id === id)?.upcomingCount,
    ).toBe(1);
    const used = await store.manager.call(
      'delete',
      store.path(`/courses/${id}`),
    );
    expect(used.code).toBe('COURSE_IN_USE');
    const unused = await store.manager.call(
      'delete',
      store.path(`/courses/${copy.data.id}`),
    );
    expect(unused.status).toBe(204);
  });

  it('決済の決まりは、このコースに最初に当たるものを読んで見せる', async () => {
    const { store } = await openShop(api);
    const [first, second] = [randomUUID(), randomUUID()];
    for (const id of [first, second])
      await store.manager.call('post', store.path('/courses'), {
        id,
        name: id,
      });
    const policy = (
      name: string,
      priority: number,
      conditions: object,
      kind: string,
    ) =>
      api.db.reservation_policies.create({
        data: {
          store_id: store.storeId,
          name,
          kind,
          priority,
          conditions,
          published_at: new Date(),
        },
      });
    await policy('全部', 5, {}, 'card_guarantee');
    await policy(
      '先払い',
      1,
      { target: 'course', course_ids: [first] },
      'prepay',
    );
    await policy('席だけ', 0, { target: 'seat' }, 'deposit');
    const { data } = await store.manager.call<CourseList>(
      'get',
      store.path('/courses'),
    );
    const payment = (id: string) =>
      data.courses.find((course) => course.id === id)?.payment;
    expect(payment(first)).toEqual({
      name: '先払い',
      kind: 'prepay',
      isConditional: false,
    });
    expect(payment(second)?.name).toBe('全部');
  });

  it('ほかの店の受付の時間・席の種類は付けられない', async () => {
    const other = await createTestStore(api);
    const reply = await store.manager.call('post', store.path('/courses'), {
      id: randomUUID(),
      name: 'x',
      seatTypeIds: [other.seatTypeId],
    });
    expect(reply.status).toBe(404);
  });
});
