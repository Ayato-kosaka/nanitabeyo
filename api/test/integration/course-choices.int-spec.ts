import { randomUUID } from 'node:crypto';
import type { CourseList, StoreCourse } from '@shared/contracts/courses';
import type {
  GuestCourseList,
  GuestCreateResult,
  GuestHold,
  GuestReservation,
} from '@shared/contracts/guestBooking';
import { addDays, dayOfWeek } from '@shared/domain/serviceDate';
import { startTestApi, type Caller, type TestApi } from './support/api';
import { createTestCategories, newDish, openShop } from './support/menu';
import { DATE, type TestStore } from './support/store';

let api: TestApi;
let store: TestStore;
let restaurantId: string;
let call: Caller;
let visitor = 0;
beforeAll(async () => {
  api = await startTestApi();
  await createTestCategories(api);
  await api.db.$executeRaw`
    INSERT INTO dish_categories (id, label_en, labels, image_url, tags) VALUES
      ('Q4', 'Tsukune', '{"ja":"つくね","en":"Tsukune"}', '', '{Q2}'), ('Q5', 'Salad', '{"ja":"サラダ"}', '', '{}'),
      ('Q6', 'Hot pot', '{"ja":"鍋"}', '', '{}'), ('Q7', 'Udon', '{"ja":"うどん"}', '', '{}'),
      ('Q8', 'Nabeyaki udon', '{"ja":"鍋焼きうどん"}', '', '{}')`;
  await api.db.$executeRaw`
    INSERT INTO dish_category_variants (dish_category_id, surface_form)
    VALUES ('Q2', 'やきとり'), ('Q2', 'yakitori'), ('Q6', 'もつ鍋')`;
});
afterAll(() => api?.close());
beforeEach(async () => {
  ({ store, restaurantId } = await openShop(api));
  visitor += 1;
  call = api.caller({ 'x-forwarded-for': `192.0.2.${visitor}` });
});

const addCourse = async (
  name: string,
  description = '',
  extra: object = {},
) => {
  const reply = await store.manager.call<StoreCourse>(
    'post',
    store.path('/courses'),
    { id: randomUUID(), name, description, priceAmount: 4000, ...extra },
  );
  expect([reply.status, reply.code]).toEqual([201, null]);
  return reply.data;
};
const choices = async (query: string, caller = call) => {
  const reply = await caller<GuestCourseList>(
    'get',
    `/v1/restaurants/${restaurantId}/booking/courses?date=${DATE}&${query}`,
  );
  if (reply.status !== 200) throw new Error(JSON.stringify(reply.body));
  return reply.data;
};
/** 見出しごとの «コース名: 該当の文章 / 選べない理由» */
const shown = ({ groups }: GuestCourseList) =>
  groups.map(({ kind, itemName, courses }) => [
    itemName ? `${kind}:${itemName}` : kind,
    ...courses.map(({ name, excerpt, problem }) =>
      [name, excerpt, problem?.kind].filter(Boolean).join(' / '),
    ),
  ]);
const book = async (courseId: string) => {
  const reply = await call<GuestCreateResult>(
    'post',
    `/v1/restaurants/${restaurantId}/booking/reservations`,
    {
      id: randomUUID(),
      startMs: store.at(18),
      partySize: 2,
      courses: [{ courseId, quantity: 2 }],
      name: '山田 花子',
      phoneE164: '+819000000001',
      email: 'guest@example.com',
    },
  );
  if (reply.status !== 201) throw new Error(JSON.stringify(reply.body));
  return reply.data;
};

describe('コースの選択', () => {
  it('選んだ料理の記載があるコースを先に出し、選べないコースも理由を付けて残す (番号 85・86・88・89・161)', async () => {
    await addCourse('大人の宴会コース', 'もつ鍋、焼き鳥2本、〆の雑炊', {
      minParty: 4,
    });
    await addCourse('鳥づくしコース', '焼き鳥5本、唐揚げ、サラダ');
    await addCourse('おまかせコース', '季節の料理をお出しします');
    await addCourse('飲み放題 120分', 'ビール、サワー、ソフトドリンク');
    const yakitori = await choices('partySize=2&dishCategoryId=Q2');
    expect(yakitori.dish).toEqual({ id: 'Q2', name: '焼き鳥' });
    expect(shown(yakitori)).toEqual([
      [
        'dish',
        '鳥づくしコース / 焼き鳥5本',
        '大人の宴会コース / 焼き鳥2本 / min_party',
      ],
      ['other', 'おまかせコース', '飲み放題 120分'],
    ]);
    expect(yakitori.groups[0].courses[1].problem).toEqual({
      kind: 'min_party',
      minParty: 4,
    });
    expect(shown(await choices('partySize=4&dishCategoryId=Q6'))[0]).toEqual([
      'dish',
      '大人の宴会コース / もつ鍋',
    ]);
    expect(shown(await choices('partySize=2&dishCategoryId=Q5'))[0]).toEqual([
      'dish',
      '鳥づくしコース / サラダ',
    ]);
  });

  it('料理を選んでいない・記載が無い・知らない料理のときは、全件を 1 つの区分で、店舗の順に返す (番号 98・158)', async () => {
    await addCourse('海鮮コース', '刺身の盛り合わせ');
    await addCourse('おまかせ');
    const all = [['all', '海鮮コース', 'おまかせ']];
    const none = await choices('partySize=2');
    expect([none.dish, shown(none)]).toEqual([null, all]);
    expect(shown(await choices('partySize=2&dishCategoryId=Q2'))).toEqual(all);
    const unknown = await choices('partySize=2&dishCategoryId=Q999');
    expect([unknown.dish, shown(unknown)]).toEqual([null, all]);
  });

  it('予約のもとになった投稿の料理で並べる。料理の指定がある場合は、指定を優先する', async () => {
    await addCourse('サラダの会', 'サラダ、うどん');
    await addCourse('鳥の会', '焼き鳥5本');
    const dish = await api.db.dishes.create({
      data: { restaurant_id: restaurantId, category_id: 'Q2' },
    });
    const post = await api.db.dish_media.create({
      data: {
        dish_id: dish.id,
        media_type: 'image',
        media_path: 'test/yakitori.jpg',
        thumbnail_path: 'test/yakitori.jpg',
        media_processing_status: 'completed',
        thumbnail_processing_status: 'completed',
      },
    });
    const source = `partySize=2&sourceDishMediaId=${post.id}`;
    expect(shown(await choices(source))[0]).toEqual([
      'dish',
      '鳥の会 / 焼き鳥5本',
    ]);
    expect(shown(await choices(`${source}&dishCategoryId=Q7`))[0]).toEqual([
      'dish',
      'サラダの会 / うどん',
    ]);
    await api.db.dish_media.update({
      where: { id: post.id },
      data: { deleted_at: new Date() },
    });
    expect((await choices(source)).dish).toBeNull();
  });

  it('公開中の品目の名前でも一致し、見出しは品目名になる。非公開の品目では一致しない (番号 92・93)', async () => {
    await addCourse('とりだんごの会', '自家製とりだんご、雑炊');
    await addCourse('つくね食べ比べコース');
    const item = await newDish(store, {
      name: '自家製とりだんご',
      dishCategoryId: 'Q4',
      isPublished: false,
    });
    expect(shown(await choices('partySize=2&dishCategoryId=Q2'))).toEqual([
      ['dish', 'つくね食べ比べコース / つくね食べ比べコース'],
      ['other', 'とりだんごの会'],
    ]);
    await store.manager.call('patch', store.path('/menu-items'), {
      items: [{ id: item.id, set: { isPublished: true } }],
    });
    expect(shown(await choices('partySize=2&dishCategoryId=Q2'))).toEqual([
      ['dish', 'つくね食べ比べコース / つくね食べ比べコース'],
      ['menu_item:自家製とりだんご', 'とりだんごの会 / 自家製とりだんご'],
    ]);
  });

  it('辞書は DB から読む: 表記の違い・別の料理の名前の一部・店舗の名前 (番号 101・166・241・246・247)', async () => {
    await api.db.stores.update({
      where: { id: store.storeId },
      data: { display_name: '焼き鳥太郎' },
    });
    await addCourse('焼き鳥太郎の海鮮コース', '刺身、天ぷら');
    await addCourse('冬の会', '鍋焼きうどん');
    await addCourse('Party', 'YAKITORI ×5');
    await addCourse('春の会', 'やきとり、サラダ');
    expect(shown(await choices('partySize=2&dishCategoryId=Q2'))).toEqual([
      ['dish', 'Party / YAKITORI ×5', '春の会 / やきとり'],
      ['other', '焼き鳥太郎の海鮮コース', '冬の会'],
    ]);
    // 「鍋焼きうどん」は、鍋ではなく、うどんとして一致する
    expect(shown(await choices('partySize=2&dishCategoryId=Q6'))[0][0]).toBe(
      'all',
    );
    expect(shown(await choices('partySize=2&dishCategoryId=Q7'))[0]).toEqual([
      'dish',
      '冬の会 / 鍋焼きうどん',
    ]);
    // 店舗の名前が料理名の一部のときは、文章から除かない
    await api.db.stores.update({
      where: { id: store.storeId },
      data: { display_name: 'とり' },
    });
    expect(shown(await choices('partySize=2&dishCategoryId=Q2'))[0]).toContain(
      '春の会 / やきとり',
    );
  });

  it('判定は店舗が書いた文章で行い、訳のある言語では訳の文章を示す', async () => {
    const { id } = await addCourse('鳥の会', '焼き鳥5本、サラダ');
    await addCourse('海の会', '刺身');
    await api.db.courses.update({
      where: { id },
      data: {
        translations: {
          en: { name: 'Bird feast', description: '5 yakitori skewers, salad' },
        },
      },
    });
    const english = api.caller({
      'x-forwarded-for': `192.0.2.${visitor}`,
      'accept-language': 'en',
    });
    const [group] = (await choices('partySize=2&dishCategoryId=Q2', english))
      .groups;
    expect(group.courses[0]).toMatchObject({
      name: 'Bird feast',
      excerpt: '5 yakitori skewers',
    });
    const [salad] = (await choices('partySize=2&dishCategoryId=Q5', english))
      .groups;
    expect(salad.courses[0].excerpt).toBe('サラダ');
  });

  it('選べない理由を 1 件ずつ返す。仮押さえ中のお客様の分は、1 日の上限に数えない (番号 18)', async () => {
    const other = [0, 1, 2, 3, 4, 5, 6].filter(
      (day) => day !== dayOfWeek(DATE),
    );
    const room = await api.db.seat_types.create({
      data: { store_id: store.storeId, name: '個室' },
    });
    await addCourse('1 人数の上限', '', { maxParty: 1 });
    await addCourse('2 曜日', '', { daysOfWeek: other });
    await addCourse('3 開始の前', '', { availableFrom: addDays(DATE, 1) });
    await addCourse('4 終了の後', '', { availableUntil: addDays(DATE, -1) });
    await addCourse('5 締切', '', { cutoffDays: 30, cutoffMinute: 0 });
    await addCourse('6 個室だけ', '', { seatTypeIds: [room.id] });
    const limited = await addCourse('7 上限', '', { dailyLimit: 2 });
    const reasons = async (query = '') =>
      Object.fromEntries(
        (await choices(`partySize=2${query}`)).groups.flatMap(({ courses }) =>
          courses.map(({ name, problem }) => [name[0], problem?.kind ?? null]),
        ),
      );
    expect(await reasons()).toEqual({
      1: 'max_party',
      2: 'weekday',
      3: 'not_started',
      4: 'ended',
      5: 'cutoff',
      6: null,
      7: null,
    });
    expect((await reasons(`&seatTypeId=${store.seatTypeId}`))[6]).toBe(
      'seat_type',
    );
    const held = await call<GuestHold>(
      'post',
      `/v1/restaurants/${restaurantId}/booking/holds`,
      {
        id: randomUUID(),
        startMs: store.at(18),
        partySize: 2,
        courses: [{ courseId: limited.id, quantity: 2 }],
      },
    );
    expect(held.status).toBe(201);
    expect((await reasons())[7]).toBe('sold_out');
    expect((await reasons(`&holdId=${held.data.id}`))[7]).toBeNull();
  });

  it('提供していないコース・ネット予約に出していないコースは返さない。形の誤った入力は断る', async () => {
    await addCourse('終了した会', '焼き鳥', { isActive: false });
    await addCourse('電話だけの会', '焼き鳥', { isWebVisible: false });
    expect((await choices('partySize=2&dishCategoryId=Q2')).groups).toEqual([]);
    for (const query of [
      'partySize=0',
      `partySize=2&holdId=x`,
      'partySize=2&minute=-1',
    ]) {
      const reply = await call(
        'get',
        `/v1/restaurants/${restaurantId}/booking/courses?date=${DATE}&${query}`,
      );
      expect(reply.status).toBe(400);
    }
  });
});

describe('店舗のコースの編集', () => {
  it('先に表示される料理を返す。お客様の画面と同じ判定で決まる (番号 87)', async () => {
    await newDish(store, { name: '自家製とりだんご', dishCategoryId: 'Q4' });
    await addCourse('鳥づくしコース', '焼き鳥5本、唐揚げ、サラダ');
    await addCourse('とりだんごの会', '自家製とりだんご、雑炊');
    await addCourse('唐揚げ抜きコース', '唐揚げなし。サラダ');
    await addCourse('おまかせコース', '季節の料理をお出しします');
    const { data } = await store.manager.call<CourseList>(
      'get',
      store.path('/courses'),
    );
    expect(
      Object.fromEntries(
        data.courses.map(({ name, dishNames }) => [name, dishNames]),
      ),
    ).toEqual({
      鳥づくしコース: ['サラダ', '唐揚げ', '焼き鳥'],
      とりだんごの会: ['つくね', '焼き鳥'],
      唐揚げ抜きコース: ['サラダ'],
      おまかせコース: [],
    });
  });
});

describe('予約した時点のコースの内容', () => {
  it('内容を変えても、受けた予約には前の名前・価格・内容が残り、新しい予約の画面は直ちに変わる (番号 103・104)', async () => {
    const course = await addCourse('鳥づくしコース', '焼き鳥5本、唐揚げ');
    const { token, id } = await book(course.id);
    const changed = await store.manager.call(
      'patch',
      store.path(`/courses/${course.id}`),
      { lockNo: 0, name: '海のコース', description: '刺身', priceAmount: 5000 },
    );
    expect(changed.status).toBe(200);
    // 人数の変更でコースの行を書き直しても、前からあるコースの内容は変わらない
    const party = await store.staff.call(
      'post',
      store.path('/mutations'),
      store.mutation({
        type: 'reservation.update',
        id,
        changes: {
          partySize: 3,
          courses: [{ courseId: course.id, quantity: 3 }],
        },
      }),
    );
    expect(party.data.results[0].code).toBe('ok');
    const read = await call<GuestReservation>('get', `/v1/booking/${token}`);
    expect(read.data.courses).toEqual([
      expect.objectContaining({
        name: '鳥づくしコース',
        quantity: 3,
        unitAmount: 4000,
        content: '焼き鳥5本、唐揚げ',
      }),
    ]);
    expect(shown(await choices('partySize=2&dishCategoryId=Q2'))).toEqual([
      ['all', '海のコース'],
    ]);
  });

  it('コースの行を削除しても、過去の予約の名前・価格・内容が残る (番号 105)', async () => {
    const course = await addCourse('鳥づくしコース', '焼き鳥5本、唐揚げ');
    const { token } = await book(course.id);
    await api.db.courses.delete({ where: { id: course.id } });
    const read = await call<GuestReservation>('get', `/v1/booking/${token}`);
    expect(read.data.courses).toEqual([
      {
        courseId: null,
        name: '鳥づくしコース',
        quantity: 2,
        unitAmount: 4000,
        currency: 'JPY',
        content: '焼き鳥5本、唐揚げ',
      },
    ]);
  });
});
