import { randomUUID } from 'node:crypto';
import type {
  DraftTranslation,
  MenuReading,
  TranslateMenuResult,
} from '@shared/contracts/menuReading';
import type { ItemsResult, MenuDetail } from '@shared/contracts/menus';
import type { StoreCourse } from '@shared/contracts/courses';
import sharp = require('sharp');
import { MenuAssistant } from '../../src/v1/business/menus/assistant/menu-assistant';
import { startTestApi, type TestApi } from './support/api';
import {
  createTestRestaurant,
  createTestStore,
  type TestStore,
} from './support/store';

let api: TestApi;
let store: TestStore;

const linkedStore = async () => {
  const created = await createTestStore(api);
  await api.db.stores.update({
    where: { id: created.storeId },
    data: { restaurant_id: await createTestRestaurant(api, '読み取りの店') },
  });
  return created;
};
const read = async (target: TestStore, body: Buffer, page = 0) =>
  api.caller({
    authorization: `Bearer ${target.manager.token}`,
    'content-type': 'image/jpeg',
  })<MenuReading>('post', target.path(`/menu-readings?page=${page}`), body);
const paper = () =>
  sharp({
    create: { width: 1200, height: 900, channels: 3, background: '#eee' },
  })
    .jpeg()
    .toBuffer();
const newMenu = async (target: TestStore, count: number) => {
  const menuId = randomUUID();
  await target.manager.call('post', target.path('/menus'), {
    id: menuId,
    name: 'ディナー',
    kind: 'dinner',
    sections: ['揚げ物'],
  });
  const reply = await target.manager.call<ItemsResult>(
    'post',
    target.path(`/menus/${menuId}/items`),
    {
      items: Array.from({ length: count }, (_, index) => ({
        id: randomUUID(),
        name: `料理${index + 1}`,
        description: index === 0 ? '自家製のたれ' : null,
        priceAmount: 500,
      })),
    },
  );
  expect(reply.status).toBe(201);
  return { menuId, items: reply.data.items };
};
const detail = async (target: TestStore, menuId: string) =>
  (
    await target.manager.call<MenuDetail>(
      'get',
      target.path(`/menus/${menuId}`),
    )
  ).data;
const translate = (target: TestStore, menuId: string, languages = ['en']) =>
  target.manager.call<TranslateMenuResult>(
    'post',
    target.path(`/menus/${menuId}/translations`),
    { languages },
  );

beforeAll(async () => {
  api = await startTestApi();
  store = await linkedStore();
});
afterAll(() => api.close());

describe('メニュー表の写真を読み取る', () => {
  it('見本の結果を «見本» と分かる形で返し、写真も品目も保存しない', async () => {
    const before = await api.db.restaurant_menu_items.count();
    const reply = await read(store, await paper());
    expect(reply.status).toBe(200);
    expect(reply.data.isSample).toBe(true);
    expect(reply.data.reading.items.length).toBeGreaterThan(0);
    expect(await api.db.restaurant_menu_items.count()).toBe(before);
    const other = await read(store, await paper(), 1);
    expect(other.data.reading.items[0].name).not.toBe(
      reply.data.reading.items[0].name,
    );
  });

  it('開けない画像は理由を返し、1 日の回数に数えない', async () => {
    const other = await linkedStore();
    const reply = await read(other, Buffer.from('not an image'));
    expect([reply.status, reply.code]).toEqual([422, 'IMAGE_UNREADABLE']);
    expect(
      await api.db.audit_logs.count({ where: { store_id: other.storeId } }),
    ).toBe(0);
  });

  it('1 日の上限を超えたら、読み取りの接続先を呼ばない', async () => {
    const other = await linkedStore();
    await api.db.audit_logs.createMany({
      data: Array.from({ length: 100 }, () => ({
        organization_id: other.organizationId,
        store_id: other.storeId,
        actor_kind: 'system',
        action: 'menu.photo_read',
        target_type: 'menu',
      })),
    });
    const called = jest.spyOn(api.get(MenuAssistant), 'readMenu');
    const reply = await read(other, await paper());
    expect([reply.status, reply.code]).toEqual([429, 'TOO_MANY_REQUESTS']);
    expect(called).not.toHaveBeenCalled();
    called.mockRestore();
  });

  it('売り切れしか変えられない人は読み取れない', async () => {
    const reply = await store.staff.call(
      'post',
      store.path('/menu-readings?page=0'),
      {},
    );
    expect(reply.status).toBe(403);
  });
});

describe('自動翻訳', () => {
  it('空いている所だけを埋め、店舗が入力した訳は変えない', async () => {
    const { menuId, items } = await newMenu(store, 3);
    await store.manager.call('patch', store.path('/menu-items'), {
      items: [
        { id: items[1].id, set: { translations: { en: { name: 'My dish' } } } },
      ],
    });
    const reply = await translate(store, menuId, ['en', 'ko']);
    expect(reply.data).toEqual({ translated: 5, remaining: 0, isSample: true });
    const { menu, sections, items: after } = await detail(store, menuId);
    expect(menu.translations.en).toMatchObject({ isDraft: true });
    expect(sections[0].translations.ko?.isDraft).toBe(true);
    expect(after[0].translations.en).toEqual({
      name: '[EN] 料理1',
      description: '[EN] 自家製のたれ',
      isDraft: true,
    });
    expect(after[1].translations.en).toEqual({ name: 'My dish' });
    expect(after[1].translations.ko?.isDraft).toBe(true);
    // 入力中の保存を断らせない
    expect(after[0].lockNo).toBe(items[0].lockNo);
    expect((await translate(store, menuId, ['en', 'ko'])).data.translated).toBe(
      0,
    );
  });

  it('品目が多いメニューは、残りの数を返しながら進む', async () => {
    const { menuId } = await newMenu(store, 25);
    const first = await translate(store, menuId);
    expect(first.data).toMatchObject({ translated: 20, remaining: 7 });
    expect((await translate(store, menuId)).data).toMatchObject({
      translated: 7,
      remaining: 0,
    });
  });

  it('日本語を変えたら、自動翻訳だけを取り除く', async () => {
    const { menuId, items } = await newMenu(store, 2);
    await translate(store, menuId, ['en', 'fr']);
    await store.manager.call('patch', store.path('/menu-items'), {
      items: [
        {
          id: items[0].id,
          set: { translations: { en: { name: 'Checked by us' } } },
        },
      ],
    });
    await store.manager.call('patch', store.path('/menu-items'), {
      items: [
        { id: items[0].id, set: { name: '新しい料理' } },
        { id: items[1].id, set: { name: '別の料理' } },
      ],
    });
    const after = (await detail(store, menuId)).items;
    expect(after[0].translations).toEqual({ en: { name: 'Checked by us' } });
    expect(after[1].translations).toEqual({});
  });

  it('翻訳している間に名前が変わった品目には、古い名前の訳を入れない', async () => {
    const { menuId, items } = await newMenu(store, 1);
    const assistant = api.get(MenuAssistant);
    const original = assistant.translate.bind(assistant);
    const spy = jest
      .spyOn(assistant, 'translate')
      .mockImplementation(async (texts, languages) => {
        await api.db.restaurant_menu_items.update({
          where: { id: items[0].id },
          data: { name: '変わった料理' },
        });
        return original(texts, languages);
      });
    const reply = await translate(store, menuId);
    spy.mockRestore();
    expect(reply.data).toMatchObject({ translated: 2, remaining: 1 });
    expect((await detail(store, menuId)).items[0].translations).toEqual({});
  });

  it('入力中の文の下書きだけを返す。コースは日本語を変えると下書きが消える', async () => {
    const draft = await store.manager.call<DraftTranslation>(
      'post',
      store.path('/translations'),
      { languages: ['en', 'zh'], name: 'おまかせ', description: '' },
    );
    expect(draft.data.translations).toEqual({
      en: { name: '[EN] おまかせ', isDraft: true },
      zh: { name: '[ZH] おまかせ', isDraft: true },
    });
    const id = randomUUID();
    const created = await store.manager.call<StoreCourse>(
      'post',
      store.path('/courses'),
      {
        id,
        name: 'おまかせ',
        priceAmount: 8000,
        translations: draft.data.translations,
      },
    );
    expect(created.status).toBe(201);
    const renamed = await store.manager.call<StoreCourse>(
      'patch',
      store.path(`/courses/${id}`),
      { lockNo: created.data.lockNo, name: '季節のおまかせ' },
    );
    expect(renamed.data.translations).toEqual({});
  });

  it('ほかの店舗のメニューは翻訳できない', async () => {
    const other = await linkedStore();
    const { menuId } = await newMenu(other, 1);
    expect((await translate(store, menuId)).status).toBe(404);
  });
});
