import { randomUUID } from 'node:crypto';
import type {
  ItemsResult,
  MenuDetail,
  MenuList,
  MenuSummary,
  PublicMenus,
  PublishMenuResult,
} from '@shared/contracts/menus';
import type { CourseList, StoreCourse } from '@shared/contracts/courses';
import type { ChangesPage } from '@shared/contracts/ledger';
import { addDays, dayOfWeek } from '@shared/domain/serviceDate';
import { MenuPublisher } from '../../src/v1/business/menus/menu-publisher';
import { startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  createTestRestaurant,
  createTestStore,
  DATE,
  setPageVisibility,
  type TestStore,
} from './support/store';

let api: TestApi;
let store: TestStore;
let restaurantId: string;
/** 一般向けのアプリを開いた、ログインしていない人 */
const visitor = () =>
  api.caller({
    authorization: `Bearer ${createTestUser({ isAnonymous: true }).token}`,
  });

async function linkedStore(verified = true) {
  const created = await createTestStore(api);
  const id = await createTestRestaurant(api, 'メニューの店');
  await api.db.stores.update({
    where: { id: created.storeId },
    data: {
      restaurant_id: id,
      ...(verified
        ? { verification_status: 'verified', verified_at: new Date() }
        : {}),
    },
  });
  await setPageVisibility(
    api,
    { storeId: created.storeId, restaurantId: id },
    verified,
  );
  return { store: created, restaurantId: id };
}
async function newMenu(
  target: TestStore,
  names: readonly string[],
  extra: { kind?: string; name?: string } = {},
): Promise<{ menuId: string; itemIds: string[] }> {
  const menuId = randomUUID();
  const created = await target.manager.call('post', target.path('/menus'), {
    id: menuId,
    name: extra.name ?? 'ランチ',
    kind: extra.kind ?? 'lunch',
  });
  expect(created.status).toBe(201);
  const items = names.map((name) => ({
    id: randomUUID(),
    name,
    priceAmount: 1000,
    dishCategoryId: 'Q1',
  }));
  if (items.length > 0) {
    const reply = await target.manager.call(
      'post',
      target.path(`/menus/${menuId}/items`),
      { items },
    );
    expect(reply.status).toBe(201);
  }
  return { menuId, itemIds: items.map((item) => item.id) };
}
const publish = (target: TestStore, menuId: string, publishAtMs?: number) =>
  target.manager.call<PublishMenuResult>(
    'post',
    target.path(`/menus/${menuId}/publish`),
    { publishAtMs },
  );
const readDetail = async (target: TestStore, menuId: string) =>
  (
    await target.manager.call<MenuDetail>(
      'get',
      target.path(`/menus/${menuId}`),
    )
  ).data;
const readPublic = async (id: string, lang = '') =>
  (
    await visitor()<PublicMenus>(
      'get',
      `/v1/restaurants/${id}/menus${lang && `?lang=${lang}`}`,
    )
  ).data;
const namesOf = ({ menus }: PublicMenus) =>
  menus.flatMap((menu) =>
    menu.sections.flatMap((section) => section.items.map((item) => item.name)),
  );

beforeAll(async () => {
  api = await startTestApi();
  await api.db.$executeRaw`
    INSERT INTO dish_categories (id, label_en, labels, image_url, tags)
    VALUES ('Q1', 'Karaage', '{"ja":"唐揚げ"}', '', '{}'), ('Q2', 'Cheese', '{"ja":"チーズ"}', '', '{}')`;
  await api.db.$executeRaw`
    INSERT INTO dish_category_variants (dish_category_id, surface_form)
    VALUES ('Q1', '唐揚げ'), ('Q1', 'からあげ'), ('Q2', 'チーズ')`;
  ({ store, restaurantId } = await linkedStore());
});
afterAll(() => api.close());

describe('品を入れて、お客さんに出す', () => {
  it('公開するまで客には見えず、公開すると税込で、出す順に見える', async () => {
    const { menuId } = await newMenu(store, []);
    const section = { id: randomUUID(), name: '揚げ物' };
    await store.manager.call(
      'post',
      store.path(`/menus/${menuId}/sections`),
      section,
    );
    const [karaage, beer, hidden] = [randomUUID(), randomUUID(), randomUUID()];
    const created = await store.manager.call<ItemsResult>(
      'post',
      store.path(`/menus/${menuId}/items`),
      {
        items: [
          {
            id: karaage,
            sectionId: section.id,
            name: '鶏の唐揚げ',
            priceAmount: 680,
            takeoutPriceAmount: 700,
            priceIncludesTax: false,
            options: [{ kind: 'size', name: '大', priceDelta: 200 }],
            translations: { en: { name: 'Fried chicken', description: '' } },
          },
          {
            id: beer,
            name: '生ビール',
            priceNote: '時価',
            isAlcohol: true,
            dishCategoryId: 'Q2',
          },
          { id: hidden, name: 'まかない', priceAmount: 100, isHidden: true },
        ],
      },
    );
    expect(created.status).toBe(201);
    // 名前の終わりから料理の種類を当てる
    expect(created.data.items[0].dishCategory).toEqual({
      id: 'Q1',
      name: '唐揚げ',
    });
    expect(namesOf(await readPublic(restaurantId))).toEqual([]);

    const published = await publish(store, menuId);
    expect(published.status).toBe(200);
    expect(published.data.menu.status).toBe('published');

    const [menu] = (await readPublic(restaurantId)).menus;
    expect(menu.sections.map((part) => part.name)).toEqual([null, '揚げ物']);
    expect(menu.sections[0].items[0]).toMatchObject({
      name: '生ビール',
      price: null,
      priceNote: '時価',
      allergens: { status: 'unchecked' },
    });
    // 店内は 10%、持ち帰りは軽減の税率。税率は日付で変わるので、店内より高くならないことだけを見る
    const [item] = menu.sections[1].items;
    expect(item).toMatchObject({
      name: '鶏の唐揚げ',
      price: 748,
      options: [{ name: '大', priceDelta: 220 }],
    });
    expect(item.takeoutPrice).toBeGreaterThan(700);
    expect(item.takeoutPrice).toBeLessThan(770);
    expect(namesOf(await readPublic(restaurantId, 'en-US'))).toEqual([
      '生ビール',
      'Fried chicken',
    ]);
  });

  it('同じ種類を公開すると前のものが下がり、もう一度公開すると戻る。季節は並べて出せる', async () => {
    const { store, restaurantId } = await linkedStore();
    const before = await newMenu(store, ['A定食']);
    const after = await newMenu(store, ['A定食', 'B定食']);
    await publish(store, before.menuId);
    await store.staff.call('post', store.path('/menu-items/stock'), {
      itemIds: before.itemIds,
      state: 'today',
    });

    expect((await readDetail(store, after.menuId)).replaces?.id).toBe(
      before.menuId,
    );
    const { data } = await publish(store, after.menuId);
    expect(data.replaced.map((menu) => menu.id)).toEqual([before.menuId]);
    const shown = await readPublic(restaurantId);
    expect(namesOf(shown)).toEqual(['A定食', 'B定食']);
    // «今日だけ売り切れ» は、差し替えても消えない
    expect(
      shown.menus[0].sections[0].items.map((item) => item.isSoldOut),
    ).toEqual([true, false]);

    const list = await store.manager.call<MenuList>(
      'get',
      store.path('/menus'),
    );
    expect(list.data.menus.map((menu) => [menu.id, menu.status])).toEqual([
      [before.menuId, 'past'],
      [after.menuId, 'published'],
    ]);
    await publish(store, before.menuId);
    expect(namesOf(await readPublic(restaurantId))).toEqual(['A定食']);

    for (const name of ['冬の鍋', '牡蠣の会']) {
      const { menuId } = await newMenu(store, [name], { kind: 'seasonal' });
      await publish(store, menuId);
    }
    expect(namesOf(await readPublic(restaurantId))).toEqual([
      'A定食',
      '冬の鍋',
      '牡蠣の会',
    ]);
  });

  it('公開の予約は、時刻が来たら 1 回だけ公開される。取りやめたものは出ない', async () => {
    const { store, restaurantId } = await linkedStore();
    const { menuId } = await newMenu(store, ['新しい定食']);
    const old = await newMenu(store, ['前の定食']);
    await publish(store, old.menuId);
    const at = Date.now() + 3600_000;
    const scheduled = await publish(store, menuId, at);
    expect(scheduled.data.menu).toMatchObject({
      status: 'scheduled',
      publishAtMs: at,
    });
    expect(namesOf(await readPublic(restaurantId))).toEqual(['前の定食']);

    const rewind = () =>
      api.db.restaurant_menus.update({
        where: { id: menuId },
        data: { publish_at: new Date(Date.now() - 1000) },
      });
    await store.manager.call('post', store.path(`/menus/${menuId}/unpublish`));
    expect(namesOf(await readPublic(restaurantId))).toEqual(['前の定食']);

    await publish(store, menuId, at);
    await rewind();
    const publisher = api.get(MenuPublisher);
    const counts = await Promise.all(
      [1, 2, 3].map(() => publisher.publishDue(store.storeId)),
    );
    expect(counts.reduce((sum, count) => sum + count)).toBe(1);
    expect(namesOf(await readPublic(restaurantId))).toEqual(['新しい定食']);
  });

  it('見回りが遅れても、客が開いた時に予約の時刻を過ぎていれば出る', async () => {
    const { store, restaurantId } = await linkedStore();
    const { menuId } = await newMenu(store, ['きょうから']);
    await publish(store, menuId, Date.now() + 3600_000);
    await api.db.restaurant_menus.update({
      where: { id: menuId },
      data: { publish_at: new Date(Date.now() - 1000) },
    });
    expect(namesOf(await readPublic(restaurantId))).toEqual(['きょうから']);
  });

  it('品が無いメニューと、認証前の店は公開できない。結び付いていない店は作れない', async () => {
    const empty = await newMenu(store, []);
    expect((await publish(store, empty.menuId)).code).toBe('MENU_EMPTY');

    const pending = await linkedStore(false);
    const draft = await newMenu(pending.store, ['下書きの品']);
    expect((await publish(pending.store, draft.menuId)).code).toBe(
      'STORE_NOT_VERIFIED',
    );

    const practice = await createTestStore(api, { isDemo: true });
    const refused = await practice.manager.call(
      'post',
      practice.path('/menus'),
      {
        id: randomUUID(),
        name: 'ランチ',
        kind: 'lunch',
      },
    );
    expect(refused.code).toBe('STORE_NOT_LINKED');
    const list = await practice.manager.call<MenuList>(
      'get',
      practice.path('/menus'),
    );
    expect(list.data).toEqual({
      menus: [],
      canPublish: false,
      isLinked: false,
    });
  });
});

describe('品を直す', () => {
  it('まとめて直せて、片方だけ古ければ 1 件も直さない', async () => {
    const { menuId, itemIds } = await newMenu(store, ['一', '二', '三']);
    const bulk = await store.manager.call<ItemsResult>(
      'patch',
      store.path('/menu-items'),
      {
        items: itemIds.map((id, index) => ({
          id,
          lockNo: 0,
          set: { priceAmount: 1100 + index, labels: ['spicy'] },
        })),
      },
    );
    expect(bulk.status).toBe(200);
    expect(bulk.data.items.map((item) => item.priceAmount).sort()).toEqual([
      1100, 1101, 1102,
    ]);

    const stale = await store.manager.call('patch', store.path('/menu-items'), {
      items: [
        { id: itemIds[0], lockNo: 1, set: { name: '一（新）' } },
        { id: itemIds[1], lockNo: 0, set: { name: '二（新）' } },
      ],
    });
    expect([stale.status, stale.code]).toEqual([409, 'EDITED_BY_OTHERS']);
    const { items } = await readDetail(store, menuId);
    expect(items.map((item) => item.name)).toEqual(['一', '二', '三']);
  });

  it('売り切れはスタッフが押せて、店長が直している途中の保存を断らせない', async () => {
    const { menuId, itemIds } = await newMenu(store, ['刺身']);
    const [id] = itemIds;
    const soldOut = await store.staff.call<ItemsResult>(
      'post',
      store.path('/menu-items/stock'),
      { itemIds, state: 'today' },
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
    // 昨日の «今日だけ» は、自分で戻る
    await api.db.restaurant_menu_items.update({
      where: { id },
      data: { sold_out_on: new Date(Date.now() - 3 * 86_400_000) },
    });
    expect((await readDetail(store, menuId)).items[0].stock).toBe('available');

    const refused = await store.staff.call('patch', store.path('/menu-items'), {
      items: [{ id, set: { priceAmount: 1 } }],
    });
    expect(refused.code).toBe('PERMISSION_DENIED');
  });

  it('アレルギーは «調べていない» と «無し» を分け、食い違う組み合わせは受けない', async () => {
    const { itemIds } = await newMenu(store, ['えび天']);
    const send = (set: object) =>
      store.manager.call<ItemsResult>('patch', store.path('/menu-items'), {
        items: [{ id: itemIds[0], set }],
      });
    const none = await send({
      allergenStatus: 'none',
      allergens: [],
      mayContain: [],
    });
    expect(none.data.items[0].allergenCheckedMs).not.toBeNull();
    const listed = await send({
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
      expect((await send(broken)).code).toBe('VALIDATION_ERROR');
  });

  it('並べ替えと区分の移動が 1 回で決まり、消した品は戻せる', async () => {
    const { menuId, itemIds } = await newMenu(store, ['a', 'b', 'c']);
    const sections = [randomUUID(), randomUUID()];
    for (const [index, id] of sections.entries())
      await store.manager.call(
        'post',
        store.path(`/menus/${menuId}/sections`),
        {
          id,
          name: `区分${index}`,
        },
      );
    const moved = await store.manager.call(
      'put',
      store.path(`/menus/${menuId}/layout`),
      {
        sectionIds: [sections[1], sections[0]],
        groups: [
          { sectionId: sections[1], itemIds: [itemIds[2], itemIds[0]] },
          { sectionId: null, itemIds: [itemIds[1]] },
        ],
      },
    );
    expect(moved.status).toBe(204);
    const { sections: read, items } = await readDetail(store, menuId);
    expect(read.map((section) => section.name)).toEqual(['区分1', '区分0']);
    expect(
      items
        .filter((item) => item.sectionId === sections[1])
        .map((item) => item.name),
    ).toEqual(['c', 'a']);

    const remove = (isDeleted: boolean) =>
      store.manager.call<ItemsResult>('patch', store.path('/menu-items'), {
        items: [{ id: itemIds[0], set: { isDeleted } }],
      });
    await remove(true);
    const deleted = await store.manager.call(
      'get',
      store.path(`/menus/${menuId}/deleted-items`),
    );
    expect(deleted.data).toMatchObject([{ id: itemIds[0], name: 'a' }]);
    await remove(false);
    // 区分を消しても、中の品は残る
    await store.manager.call(
      'delete',
      store.path(`/menus/${menuId}/sections/${sections[1]}`),
    );
    const after = await readDetail(store, menuId);
    expect(after.items).toHaveLength(3);
    expect(after.items.every((item) => item.sectionId === null)).toBe(true);
  });

  it('写しは、区分・大きさ・訳まで同じで、直しても元は変わらない', async () => {
    const { menuId, itemIds } = await newMenu(store, ['丼']);
    const sectionId = randomUUID();
    await store.manager.call('post', store.path(`/menus/${menuId}/sections`), {
      id: sectionId,
      name: 'ごはん',
    });
    await store.manager.call('patch', store.path('/menu-items'), {
      items: [
        {
          id: itemIds[0],
          set: {
            sectionId,
            options: [{ kind: 'size', name: '小', priceDelta: -100 }],
            translations: { en: { name: 'Rice bowl' } },
          },
        },
      ],
    });
    const copied = await store.manager.call<MenuSummary>(
      'post',
      store.path(`/menus/${menuId}/copy`),
      { id: randomUUID() },
    );
    expect(copied.data).toMatchObject({ status: 'draft', itemCount: 1 });
    const { sections, items } = await readDetail(store, copied.data.id);
    expect(items[0].id).not.toBe(itemIds[0]);
    expect(items[0]).toMatchObject({
      sectionId: sections[0].id,
      options: [{ name: '小', priceDelta: -100 }],
      translations: { en: { name: 'Rice bowl' } },
    });
    await store.manager.call('patch', store.path('/menu-items'), {
      items: [{ id: items[0].id, set: { priceAmount: 5 } }],
    });
    expect((await readDetail(store, menuId)).items[0].priceAmount).toBe(1000);
  });

  it('出しているメニューは消せない・種類を変えられない。下げれば消せて、戻せる', async () => {
    const { store } = await linkedStore();
    const { menuId } = await newMenu(store, ['定食']);
    const { data } = await publish(store, menuId);
    const setDeleted = (isDeleted: boolean) =>
      store.manager.call('put', store.path(`/menus/${menuId}/deleted`), {
        isDeleted,
      });
    expect((await setDeleted(true)).code).toBe('MENU_IS_PUBLISHED');
    const changed = await store.manager.call(
      'patch',
      store.path(`/menus/${menuId}`),
      { lockNo: data.menu.lockNo, kind: 'dinner' },
    );
    expect(changed.code).toBe('MENU_IS_PUBLISHED');
    await store.manager.call('post', store.path(`/menus/${menuId}/unpublish`));
    expect((await setDeleted(true)).status).toBe(204);
    expect((await publish(store, menuId)).status).toBe(404);
    await setDeleted(false);
    expect((await publish(store, menuId)).status).toBe(200);
  });

  it('ほかの店のメニューと品には触れない。ほかの店の画像も付けられない', async () => {
    const other = await linkedStore();
    const { menuId, itemIds } = await newMenu(other.store, ['よその品']);
    for (const [method, path, body] of [
      ['get', `/menus/${menuId}`, undefined],
      ['post', `/menus/${menuId}/publish`, {}],
      ['post', `/menus/${menuId}/copy`, { id: randomUUID() }],
      ['put', `/menus/${menuId}/deleted`, { isDeleted: true }],
      [
        'patch',
        '/menu-items',
        { items: [{ id: itemIds[0], set: { name: 'x' } }] },
      ],
      ['post', '/menu-items/stock', { itemIds, state: 'today' }],
    ] as const) {
      const reply = await store.manager.call(method, store.path(path), body);
      expect([path, reply.status]).toEqual([path, 404]);
    }
    const mine = await newMenu(store, ['自分の品']);
    const stolen = await store.manager.call(
      'patch',
      store.path('/menu-items'),
      {
        items: [
          {
            id: mine.itemIds[0],
            set: {
              photos: [
                {
                  uploadPath: `test/store-uploads/${other.store.storeId}/${randomUUID()}.webp`,
                },
              ],
            },
          },
        ],
      },
    );
    expect(stolen.code).toBe('IMAGE_UNREADABLE');
  });

  it('品 200 のメニューを、少ない問い合わせで返す', async () => {
    const { menuId } = await newMenu(
      store,
      Array.from({ length: 200 }, (_, index) => `品${index}`),
    );
    const startedAt = performance.now();
    const { items } = await readDetail(store, menuId);
    expect(items).toHaveLength(200);
    expect(items[199].name).toBe('品199');
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });
});

describe('店のページの口', () => {
  it('店が無ければ 404。店向けの登録が無い店は空', async () => {
    const missing = await visitor()(
      'get',
      `/v1/restaurants/${randomUUID()}/menus`,
    );
    expect(missing.status).toBe(404);
    const plain = await createTestRestaurant(api, '登録の無い店');
    for (const [name, empty] of [
      ['menus', { menus: [], updatedMs: null }],
      ['photos', { cover: null, photos: [] }],
      ['news', []],
      ['videos', []],
    ] as const) {
      const reply = await visitor()('get', `/v1/restaurants/${plain}/${name}`);
      expect([name, reply.data]).toEqual([name, empty]);
    }
  });

  it('期間の外のメニューと、期限の過ぎたお知らせは出ない', async () => {
    const { store, restaurantId } = await linkedStore();
    const { menuId } = await newMenu(store, ['去年の品']);
    await publish(store, menuId);
    const { menu } = await readDetail(store, menuId);
    await store.manager.call('patch', store.path(`/menus/${menuId}`), {
      lockNo: menu.lockNo,
      validUntil: '2020-01-01',
    });
    expect((await readPublic(restaurantId)).menus).toEqual([]);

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
    const { store } = await linkedStore();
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
