import { randomUUID } from 'node:crypto';
import type {
  DraftTranslation,
  MenuReading,
  TranslateMenuResult,
} from '@shared/contracts/menuReading';
import type { StoreCourse } from '@shared/contracts/courses';
import sharp = require('sharp');
import { MenuAssistant } from '../../src/v1/business/menus/assistant/menu-assistant';
import { startTestApi, type TestApi } from './support/api';
import {
  addSection,
  changeDish,
  newDishes,
  openShop,
  readCatalog,
} from './support/menu';
import type { TestStore } from './support/store';

let api: TestApi;
let store: TestStore;

const linkedStore = async () => (await openShop(api)).store;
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
/** 見出し 1 件と、その中の料理 count 件を登録した店舗 */
const shopWithDishes = async (count: number) => {
  const target = await linkedStore();
  const sectionId = await addSection(target, '揚げ物');
  const items = await newDishes(
    target,
    Array.from({ length: count }, (_, index) => ({
      sectionId,
      name: `料理${index + 1}`,
      description: index === 0 ? '自家製のたれ' : null,
      dishCategoryId: null,
      isPublished: false,
    })),
  );
  return { store: target, items };
};
const translate = (target: TestStore, languages = ['en']) =>
  target.manager.call<TranslateMenuResult>(
    'post',
    target.path('/menu-items/translations'),
    { languages },
  );

beforeAll(async () => {
  api = await startTestApi();
  store = await linkedStore();
});
afterAll(() => api.close());

describe('メニュー表の写真を読み取る', () => {
  it('見本の結果を «見本» と分かる形で返し、写真も料理も保存しない', async () => {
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
        action: 'menu_item.photo_read',
        target_type: 'menu_item',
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
  it('翻訳の無い項目だけを自動で翻訳し、店舗が入力した翻訳は変更しない', async () => {
    const { store, items } = await shopWithDishes(3);
    await changeDish(store, items[1].id, {
      translations: { en: { name: 'My dish' } },
    });
    const reply = await translate(store, ['en', 'ko']);
    expect(reply.data).toEqual({ translated: 4, remaining: 0, isSample: true });
    const { sections, items: after } = await readCatalog(store);
    expect(sections[0].translations.ko?.isDraft).toBe(true);
    expect(after[0].translations.en).toEqual({
      name: '[EN] 料理1',
      description: '[EN] 自家製のたれ',
      isDraft: true,
    });
    expect(after[1].translations.en).toEqual({ name: 'My dish' });
    expect(after[1].translations.ko?.isDraft).toBe(true);
    // 編集中の保存を拒否しない
    expect(after[0].lockNo).toBe(items[0].lockNo);
    expect((await translate(store, ['en', 'ko'])).data.translated).toBe(0);
  });

  it('料理が多い店舗では、残りの数を返しながら進む', async () => {
    const { store } = await shopWithDishes(25);
    const first = await translate(store);
    expect(first.data).toMatchObject({ translated: 20, remaining: 6 });
    expect((await translate(store)).data).toMatchObject({
      translated: 6,
      remaining: 0,
    });
  });

  it('日本語を変更すると、自動翻訳だけを取り除く', async () => {
    const { store, items } = await shopWithDishes(2);
    await translate(store, ['en', 'fr']);
    await changeDish(store, items[0].id, {
      translations: { en: { name: 'Checked by us' } },
    });
    await changeDish(store, items[0].id, { name: '新しい料理' });
    await changeDish(store, items[1].id, { name: '別の料理' });
    const after = (await readCatalog(store)).items;
    expect(after[0].translations).toEqual({ en: { name: 'Checked by us' } });
    expect(after[1].translations).toEqual({});
  });

  it('翻訳している間に名前が変わった料理には、古い名前の翻訳を登録しない', async () => {
    const { store, items } = await shopWithDishes(1);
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
    const reply = await translate(store);
    spy.mockRestore();
    expect(reply.data).toMatchObject({ translated: 1, remaining: 1 });
    expect((await readCatalog(store)).items[0].translations).toEqual({});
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

  it('ほかの店舗の料理は翻訳しない', async () => {
    const other = await shopWithDishes(1);
    await translate(store);
    const { items } = await readCatalog(other.store);
    expect(items[0].translations).toEqual({});
    const path = other.store.path('/menu-items/translations');
    const refused = await store.manager.call('post', path, {
      languages: ['en'],
    });
    expect(refused.status).toBe(404);
  });
});
