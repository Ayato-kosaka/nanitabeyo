import { randomUUID } from 'node:crypto';
import type { AlertList } from '@shared/contracts/alerts';
import type { Page } from '@shared/contracts/common';
import type { PublicPhotos } from '@shared/contracts/menus';
import type {
  Announcement,
  AnnouncementAudience,
  OpsContent,
  OpsContentReport,
  OpsContentStop,
  OpsStoreReport,
  OrganizationHit,
  SharedStore,
  SharedStoreView,
  SupportGrantState,
} from '@shared/contracts/ops';
import type {
  ChangeRequest,
  ChangeRequestReview,
} from '@shared/contracts/stores';
import { storeImageDirectory, storeImagePath } from '@shared/domain/storeImage';
import { type Caller, startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import { visitorOf } from './support/menu';
import {
  createTestRestaurant,
  createTestStore,
  DATE,
  nameTestUser,
  passSecondFactor,
  setPageVisibility,
  type TestStore,
} from './support/store';

const DAY_MS = 86_400_000;
let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
jest.setTimeout(90_000);

async function createOperator(role: 'admin' | 'support' = 'admin') {
  const user = createTestUser();
  await api.db.operators.create({ data: { user_id: user.userId, role } });
  await passSecondFactor(api, user);
  return {
    ...user,
    call: api.caller({ authorization: `Bearer ${user.token}` }),
  };
}
async function linkedStore(name = '審査の店') {
  const store = await createTestStore(api);
  const restaurantId = await createTestRestaurant(api, name);
  await api.db.stores.update({
    where: { id: store.storeId },
    data: {
      restaurant_id: restaurantId,
      display_name: name,
      verification_status: 'verified',
      verified_at: new Date(),
    },
  });
  return { store, restaurantId };
}
const alertsOf = async (member: TestStore['owner']) =>
  (await member.call<AlertList>('get', '/v1/business/me/alerts')).data.items;

describe('運営への画面の共有', () => {
  const grantPath = (store: TestStore) => store.path('/support-grant');
  const share = (store: TestStore, includesGuests = false) =>
    store.manager.call<SupportGrantState>('post', grantPath(store), {
      minutes: 30,
      includesGuests,
    });
  const view = (
    operator: Awaited<ReturnType<typeof createOperator>>,
    store: TestStore,
  ) =>
    operator.call<SharedStoreView>(
      'get',
      `/v1/admin/shared-stores/${store.storeId}?date=${DATE}`,
    );

  it('共有を開始するまで、運営は店舗の情報を確認できない', async () => {
    const store = await createTestStore(api);
    const operator = await createOperator('support');
    expect((await view(operator, store)).status).toBe(404);

    const { status, data } = await share(store);
    expect(status).toBe(200);
    expect(data.grant).toMatchObject({ includesGuests: false });
    const minutes = ((data.grant?.expiresMs ?? 0) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(28);
    expect(minutes).toBeLessThanOrEqual(30.1);

    const list = await operator.call<SharedStore[]>(
      'get',
      '/v1/admin/shared-stores',
    );
    expect(list.data.map((item) => item.storeId)).toContain(store.storeId);
    expect((await view(operator, store)).data).toMatchObject({
      storeId: store.storeId,
      date: DATE,
    });
  });

  it('お客様の情報は、店舗が含めて共有したときだけ返す', async () => {
    const store = await createTestStore(api);
    const operator = await createOperator('support');
    const startAt = new Date(`${DATE}T10:00:00Z`);
    await api.db.reservations.create({
      data: {
        store_id: store.storeId,
        code: randomUUID().slice(0, 8).toUpperCase(),
        status: 'confirmed',
        party_size: 3,
        start_at: startAt,
        end_at: new Date(startAt.getTime() + 2 * 3_600_000),
        service_date: new Date(DATE),
        source: 'phone',
        guest_name: '山田 花子',
        guest_phone_e164: '+819011112222',
        staff_note: '窓側を希望',
      },
    });

    await share(store);
    const hidden = await view(operator, store);
    expect(hidden.data.reservations).toMatchObject([
      { partySize: 3, source: 'phone', guest: null },
    ]);
    expect(JSON.stringify(hidden.data)).not.toMatch(/山田|\+8190|窓側/);

    await share(store, true);
    expect((await view(operator, store)).data.reservations).toMatchObject([
      {
        guest: {
          name: '山田 花子',
          phoneE164: '+819011112222',
          staffNote: '窓側を希望',
        },
      },
    ]);
    expect(
      await api.db.support_grants.count({
        where: { store_id: store.storeId, revoked_at: null },
      }),
    ).toBe(1);
  });

  it('店舗が終了すると直ちに、期限を過ぎると自動で、確認できなくなる', async () => {
    const store = await createTestStore(api);
    const operator = await createOperator('support');
    await share(store);
    expect((await store.manager.call('delete', grantPath(store))).status).toBe(
      204,
    );
    expect((await view(operator, store)).status).toBe(404);

    await share(store);
    await api.db.$executeRaw`
      UPDATE business.support_grants SET created_at = now() - interval '40 minutes', expires_at = now() - interval '10 minutes'
      WHERE store_id = ${store.storeId}::uuid AND revoked_at IS NULL`;
    expect((await view(operator, store)).status).toBe(404);
    expect(
      (await store.manager.call<SupportGrantState>('get', grantPath(store)))
        .data,
    ).toEqual({ grant: null });
  });

  it('スタッフは共有できず、運営でない人には画面があることも教えない', async () => {
    const store = await createTestStore(api);
    expect(
      (
        await store.staff.call('post', grantPath(store), {
          minutes: 30,
          includesGuests: false,
        })
      ).status,
    ).toBe(403);
    await share(store);
    expect(
      (
        await store.owner.call(
          'get',
          `/v1/admin/shared-stores/${store.storeId}`,
        )
      ).status,
    ).toBe(404);
  });

  it('運営が確認したことを店舗の履歴に残す。開き直しは 1 件にまとめる', async () => {
    const store = await createTestStore(api);
    const operator = await createOperator('support');
    await share(store);
    await view(operator, store);
    await view(operator, store);
    const logs = await api.db.audit_logs.findMany({
      where: { store_id: store.storeId, action: { startsWith: 'support.' } },
      orderBy: { id: 'asc' },
      select: { action: true, actor_kind: true },
    });
    expect(logs).toEqual([
      { action: 'support.view_shared', actor_kind: 'member' },
      { action: 'support.viewed', actor_kind: 'operator' },
    ]);
  });
});

describe('掲載内容の審査', () => {
  const published = async (
    operator: Awaited<ReturnType<typeof createOperator>>,
    storeId: string,
    query = '',
  ) => {
    const { data } = await operator.call<Page<OpsContent>>(
      'get',
      `/v1/admin/contents?limit=100${query}`,
    );
    return data.items.filter((item) => item.storeId === storeId);
  };
  const addPhoto = (
    store: TestStore,
    restaurantId: string,
    isPublished = true,
  ) =>
    api.db.restaurant_photos.create({
      data: {
        restaurant_id: restaurantId,
        owner_store_id: store.storeId,
        image_path: storeImagePath(
          storeImageDirectory('test', store.storeId, randomUUID()),
        ),
        caption: '店内',
        is_published: isPublished,
        uploaded_by: randomUUID(),
      },
    });

  it('公開中のものだけを新しい順に返し、下書きと終了したお知らせを含めない。解約中の店舗のものは、停止できるように残す', async () => {
    const { store, restaurantId } = await linkedStore();
    const operator = await createOperator('support');
    const photo = await addPhoto(store, restaurantId);
    await addPhoto(store, restaurantId, false);
    const news = (title: string, endsMs: number) =>
      api.db.restaurant_news.create({
        data: {
          restaurant_id: restaurantId,
          owner_store_id: store.storeId,
          title,
          body: '本文',
          is_published: true,
          starts_at: new Date(endsMs - 5 * DAY_MS),
          ends_at: new Date(endsMs),
          created_by: randomUUID(),
        },
      });
    await news('終了したお知らせ', Date.now() - DAY_MS);
    const current = await news('掲載中のお知らせ', Date.now() + DAY_MS);

    const listed = [
      { kind: 'news', id: current.id, title: '掲載中のお知らせ' },
      { kind: 'photo', id: photo.id, storeName: '審査の店' },
    ];
    expect(await published(operator, store.storeId)).toMatchObject(listed);
    expect(
      await published(operator, store.storeId, '&kind=photo'),
    ).toHaveLength(1);
    await api.db.stores.update({
      where: { id: store.storeId },
      data: { status: 'closed', closed_at: new Date() },
    });
    // 運営者でなくなった店舗のものは、一般の利用者に表示しないため、一覧にも含めない
    for (const [status, expected] of [
      ['unverified', []],
      ['verified', listed],
    ] as const) {
      await api.db.stores.update({
        where: { id: store.storeId },
        data: { verification_status: status },
      });
      expect(await published(operator, store.storeId)).toMatchObject(expected);
    }
    for (const { kind, id } of listed) {
      const { status } = await operator.call(
        'post',
        `/v1/admin/contents/${kind}/${id}/unpublish`,
        { reason: '不適切な内容のため' },
      );
      expect(status).toBe(204);
    }
    expect(await published(operator, store.storeId)).toEqual([]);
    // 再開しても、停止したものは表示に戻らない
    await api.db.stores.update({
      where: { id: store.storeId },
      data: { status: 'active', closed_at: null },
    });
    expect(await published(operator, store.storeId)).toEqual([]);
  });

  it('続きの読み込みで、同じ時刻に公開したものを飛ばさない', async () => {
    const { store, restaurantId } = await linkedStore();
    const operator = await createOperator('support');
    await api.db.$executeRaw`
      INSERT INTO restaurant_photos (restaurant_id, owner_store_id, image_path, is_published, uploaded_by, created_at)
      SELECT ${restaurantId}::uuid, ${store.storeId}::uuid, 'stores/x/' || n || '.webp', true, gen_random_uuid(),
        '2099-01-01T00:00:00Z'::timestamptz + make_interval(secs => n * 0.0001)
      FROM generate_series(1, 7) n`;
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const { data }: { data: Page<OpsContent> } = await operator.call(
        'get',
        `/v1/admin/contents?limit=3${cursor ? `&cursor=${cursor}` : ''}`,
      );
      seen.push(
        ...data.items
          .filter((item) => item.storeId === store.storeId)
          .map((item) => item.id),
      );
      cursor = seen.length < 7 ? data.nextCursor : null;
    } while (cursor);
    expect(new Set(seen).size).toBe(7);
    expect(seen).toHaveLength(7);
    await api.db.restaurant_photos.deleteMany({
      where: { owner_store_id: store.storeId },
    });
  });

  it('掲載を停止すると一般向けから消え、理由がオーナーに届く。2 回目は断る', async () => {
    const { store, restaurantId } = await linkedStore();
    const operator = await createOperator('support');
    const photo = await addPhoto(store, restaurantId);
    const unpublish = () =>
      operator.call('post', `/v1/admin/contents/photo/${photo.id}/unpublish`, {
        reason: '店舗と関係のない画像のため',
      });
    expect((await unpublish()).status).toBe(204);
    expect(await published(operator, store.storeId)).toEqual([]);
    expect(await alertsOf(store.owner)).toMatchObject([
      {
        title: '店舗の写真の掲載を停止しました',
        body: 'なに食べよ運営が、審査の店の店舗の写真の掲載を停止しました。\n対象: 店内\n理由: 店舗と関係のない画像のため\n同じ写真は公開できません。「写真」の画面から、別の写真を登録できます。',
        path: `/app/${store.storeId}/photos`,
      },
    ]);
    expect(await unpublish()).toMatchObject({
      status: 409,
      code: 'EDITED_BY_OTHERS',
    });
    expect(
      (
        await operator.call(
          'post',
          `/v1/admin/contents/menu/${photo.id}/unpublish`,
          { reason: '理由' },
        )
      ).status,
    ).toBe(404);
  });

  it('停止した店舗の写真は、公開の設定とメイン写真の設定のどちらでも表示に戻せない。解除の後は、店舗が公開できる', async () => {
    const { store, restaurantId } = await linkedStore();
    await setPageVisibility(
      api,
      { storeId: store.storeId, restaurantId },
      true,
    );
    const operator = await createOperator('support');
    const other = await addPhoto(store, restaurantId);
    const photo = await addPhoto(store, restaurantId);
    const setCover = () =>
      store.manager.call<{ id: string }>('put', store.path('/photos/cover'), {
        photoId: photo.id,
        focal: { x: 20, y: 80 },
      });
    const change = (input: object) =>
      store.manager.call('patch', store.path(`/photos/${photo.id}`), input);
    /** 一般向けの店舗ページに表示している画像の数 */
    const shown = async () => {
      const { data } = await visitorOf(api)<PublicPhotos>(
        'get',
        `/v1/restaurants/${restaurantId}/photos`,
      );
      return [...(data.cover ? [data.cover] : []), ...data.photos].map(
        ({ image }) => image.path,
      );
    };
    const stop = (id: string) =>
      operator.call('post', `/v1/admin/contents/photo/${id}/unpublish`, {
        reason: '店舗と関係のない画像のため',
      });
    const stops = async () =>
      (
        await operator.call<Page<OpsContentStop>>(
          'get',
          '/v1/admin/content-stops?limit=100',
        )
      ).data.items.filter((item) => item.fileUrl?.includes(store.storeId));
    const cover = await setCover();
    expect(await shown()).toHaveLength(2);

    // メイン写真は、元の写真と同じ画像である。片方の停止で、両方の表示を止める
    expect((await stop(cover.data.id)).status).toBe(204);
    expect(await shown()).toEqual([other.image_path]);
    expect(
      (await published(operator, store.storeId)).map(({ id }) => id),
    ).toEqual([other.id]);
    expect((await stop(photo.id)).code).toBe('EDITED_BY_OTHERS');

    for (const refused of [
      await change({ isPublished: true }),
      await change({ isPublished: true, focal: { x: 0, y: 0 } }),
      await setCover(),
    ])
      expect([refused.status, refused.code]).toEqual([422, 'PHOTO_STOPPED']);
    // 公開しない変更は受け付ける
    expect((await change({ caption: '店内の様子' })).status).toBe(200);
    expect(await shown()).toEqual([other.image_path]);

    const [item, ...rest] = await stops();
    expect(rest).toEqual([]);
    expect(item).toMatchObject({
      kind: 'photo',
      storeName: '審査の店',
      title: '店内の様子',
      reason: '店舗と関係のない画像のため',
      isVideo: false,
    });
    expect(item.fileUrl).toContain(
      photo.image_path.slice(0, photo.image_path.lastIndexOf('/')),
    );
    const lift = ({ id }: OpsContentStop) =>
      operator.call('delete', `/v1/admin/content-stops/${id}`);
    expect((await lift(item)).status).toBe(204);
    const [notice] = await alertsOf(store.owner);
    expect(notice).toMatchObject({
      title: '店舗の写真の掲載の停止を解除しました',
      path: `/app/${store.storeId}/photos`,
    });
    expect(notice.body).toContain('「写真」の画面で公開してください。');
    // 自動では表示に戻らない
    expect(await shown()).toEqual([other.image_path]);
    expect((await change({ isPublished: true })).status).toBe(200);
    expect(await shown()).toHaveLength(2);

    // 店舗が削除した写真は、解除しても表示に戻せないため、停止中の一覧に含めない
    expect((await stop(photo.id)).status).toBe(204);
    expect(await stops()).toHaveLength(1);
    await store.manager.call('delete', store.path(`/photos/${photo.id}`));
    expect(await stops()).toEqual([]);
  });

  it('店舗情報の誤りの報告は、運営の対応が必要な回答か、期限の経過の後に、運営の一覧に入る', async () => {
    const { store, restaurantId } = await linkedStore();
    const operator = await createOperator('support');
    const report = (data: object) =>
      api.db.restaurant_reports.create({
        data: {
          restaurant_id: restaurantId,
          reporter_user_id: randomUUID(),
          field: 'name',
          proposed_value: '新しい店名',
          store_id: store.storeId,
          ...data,
        },
      });
    const waiting = await report({});
    const accepted = await report({
      store_answer: 'accepted',
      store_answered_at: new Date(),
    });
    const overdue = await report({
      field: 'closed',
      proposed_value: null,
      created_at: new Date(Date.now() - 8 * DAY_MS),
    });
    const list = async (status = 'pending') =>
      (
        await operator.call<OpsStoreReport[]>(
          'get',
          `/v1/admin/store-reports?status=${status}`,
        )
      ).data;
    const reasons = new Map(
      (await list()).map((item) => [item.id, item.reason]),
    );
    expect(reasons.get(accepted.id)).toBe('store_accepted');
    expect(reasons.get(overdue.id)).toBe('no_answer');
    expect(reasons.has(waiting.id)).toBe(false);

    const decide = () =>
      operator.call('post', `/v1/admin/store-reports/${accepted.id}/decision`, {
        decision: 'rejected',
        note: '店舗に電話で確認',
      });
    expect((await decide()).status).toBe(204);
    expect((await decide()).code).toBe('EDITED_BY_OTHERS');
    expect(
      (await list('done')).find((item) => item.id === accepted.id),
    ).toMatchObject({
      status: 'rejected',
      storeAnswer: 'accepted',
      note: '店舗に電話で確認',
    });
  });

  it('通報された口コミは、運営が継続か確認の依頼かを決める。口コミは削除されない', async () => {
    const { store, restaurantId } = await linkedStore();
    const operator = await createOperator('support');
    const userId = randomUUID();
    await api.db.users.create({
      data: {
        id: userId,
        display_name: '投稿者',
        username: `u_${userId.slice(0, 8)}`,
        preferred_locale: 'ja',
      },
    });
    await api.db.dish_categories.upsert({
      where: { id: 'Q-ops-review' },
      create: {
        id: 'Q-ops-review',
        label_en: 'Test',
        labels: { ja: '審査の料理' },
        image_url: '',
        tags: [],
      },
      update: {},
    });
    const dish = await api.db.dishes.create({
      data: { restaurant_id: restaurantId, category_id: 'Q-ops-review' },
    });
    const review = await api.db.dish_reviews.create({
      data: {
        dish_id: dish.id,
        comment: '提供が遅い',
        original_language_code: 'ja',
        user_id: userId,
        rating: 2,
      },
    });
    const flagged = await store.manager.call(
      'post',
      store.path(`/voices/review/${review.id}/flag`),
      { reason: 'spam', detail: '同じ文章の投稿が続いています' },
    );
    expect(flagged.status).toBe(204);
    const find = async (status = 'pending') =>
      (
        await operator.call<OpsContentReport[]>(
          'get',
          `/v1/admin/content-reports?status=${status}&limit=200`,
        )
      ).data.find((item) => item.comment === '提供が遅い');
    const report = await find();
    expect(report).toMatchObject({
      kind: 'review',
      isFromStore: true,
      restaurantName: '審査の店',
      rating: 2,
      reason: 'spam',
      isRemoved: false,
      status: 'pending',
    });
    const decide = (decision: string, status = 'pending') =>
      operator.call(
        'post',
        `/v1/admin/content-reports/${report?.id}/decision`,
        { decision, status },
      );
    expect((await decide('escalate')).status).toBe(204);
    expect(await find()).toMatchObject({ status: 'reviewing' });
    for (const status of ['pending', 'reviewing'])
      expect((await decide('escalate', status)).status).toBe(409);
    expect((await decide('keep', 'reviewing')).status).toBe(204);
    expect(await find()).toBeUndefined();
    expect(await find('done')).toMatchObject({ status: 'rejected' });
    expect(
      await api.db.dish_reviews.findUniqueOrThrow({ where: { id: review.id } }),
    ).toMatchObject({ deleted_at: null, comment: '提供が遅い' });
  });
});

describe('店舗の申請の、対応済みの一覧', () => {
  const ask = async (store: TestStore, name: string) => {
    const { status, data } = await store.manager.call<ChangeRequest>(
      'post',
      store.path('/change-requests'),
      { kind: 'name', name, reason: null },
    );
    expect(status).toBe(201);
    return data.id;
  };
  const withdraw = async (store: TestStore, id: string) =>
    expect(
      (
        await store.manager.call(
          'post',
          store.path(`/change-requests/${id}/withdraw`),
        )
      ).status,
    ).toBe(204);
  const list = async (call: Caller, status = 'done') =>
    (
      await call<ChangeRequestReview[]>(
        'get',
        `/v1/admin/change-requests?status=${status}&limit=100`,
      )
    ).data;

  it('店舗が取り消した申請を、取り下げとして、新しい順に含める。理由が記録に無い場合は返さない', async () => {
    const { store } = await linkedStore();
    const operator = await createOperator('support');
    await nameTestUser(api, operator.userId, '山田 太郎');
    const cancelled = await ask(store, '取り消し');
    await withdraw(store, cancelled);
    const unknown = await ask(store, '記録なし');
    await api.db.store_change_requests.update({
      where: { id: unknown },
      data: { status: 'withdrawn', updated_at: new Date() },
    });
    const approved = await ask(store, '承認');
    const decided = await operator.call(
      'post',
      `/v1/admin/change-requests/${approved}/decision`,
      { decision: 'approve', note: null },
    );
    expect(decided.status).toBe(204);
    const mine = (await list(operator.call)).filter(
      (item) => item.store.id === store.storeId,
    );
    expect(mine).toMatchObject([
      {
        id: approved,
        status: 'approved',
        reviewedByName: '山田 太郎',
        withdrawn: null,
      },
      { id: unknown, status: 'withdrawn', withdrawn: { reason: null } },
      {
        id: cancelled,
        status: 'withdrawn',
        reviewedAt: null,
        reviewedByName: null,
        withdrawn: { at: expect.any(String) as string, reason: 'by_store' },
      },
    ]);
    expect(
      (await list(operator.call, 'pending')).filter(
        (item) => item.store.id === store.storeId,
      ),
    ).toEqual([]);
  });

  it('2 人の担当者が同時に処理すると、後の人には、先に処理されたことが分かる。一覧には、先の人の氏名を返す', async () => {
    const { store } = await linkedStore();
    const people = [await createOperator(), await createOperator('support')];
    const names = ['山田 太郎', '佐々木 花子'];
    for (const [n, { userId }] of people.entries())
      await nameTestUser(api, userId, names[n]);
    const id = await ask(store, '新しい店名');
    const results = await Promise.all(
      people.map(({ call }, n) =>
        call(
          'post',
          `/v1/admin/change-requests/${id}/decision`,
          n === 0
            ? { decision: 'approve', note: null }
            : { decision: 'reject', rejectCode: 'other', note: null },
        ),
      ),
    );
    const winner = results.findIndex(({ status }) => status === 204);
    expect(results[1 - winner]).toMatchObject({
      status: 409,
      code: 'VERIFICATION_NOT_PENDING',
    });
    expect(
      (await list(people[1 - winner].call)).find((item) => item.id === id),
    ).toMatchObject({
      status: winner === 0 ? 'approved' : 'rejected',
      reviewedByName: names[winner],
    });
  });

  it('運営でない人は、一覧を表示できない', async () => {
    const { store } = await linkedStore();
    for (const path of [
      'change-requests?status=done',
      'verifications?status=done',
      'disputes?status=done',
      'store-reports?status=done',
    ])
      expect((await store.owner.call('get', `/v1/admin/${path}`)).status).toBe(
        404,
      );
  });
});

describe('店舗へのお知らせ', () => {
  const publish = (
    operator: Awaited<ReturnType<typeof createOperator>>,
    store: TestStore,
    id: string,
    sendsEmail = false,
  ) =>
    operator.call('post', '/v1/admin/announcements', {
      id,
      title: 'システムの点検',
      body: '1月10日 2:00〜4:00 に点検を行います。\nこの間は予約台帳を閲覧のみ利用できます。',
      organizationIds: [store.organizationId],
      sendsEmail,
    });

  it('オーナーの通知に 1 回だけ届き、既読の数が運営の一覧に出る', async () => {
    const store = await createTestStore(api);
    const operator = await createOperator('admin');
    const id = randomUUID();
    const audience = await operator.call<AnnouncementAudience>(
      'post',
      '/v1/admin/announcements/audience',
      { organizationIds: [store.organizationId] },
    );
    expect(audience.data).toEqual({ organizations: 1, people: 1 });
    expect((await publish(operator, store, id)).status).toBe(204);
    expect((await publish(operator, store, id)).status).toBe(204);

    const alerts = await alertsOf(store.owner);
    expect(alerts).toMatchObject([
      {
        title: 'システムの点検',
        body: expect.stringContaining('閲覧のみ') as string,
        path: '/app/notifications',
      },
    ]);
    expect(JSON.stringify(alerts)).not.toContain(operator.userId);
    expect(await alertsOf(store.manager)).toEqual([]);
    await store.owner.call('post', '/v1/business/me/alerts/read', {});
    const { data } = await operator.call<Announcement[]>(
      'get',
      '/v1/admin/announcements',
    );
    expect(data.find((item) => item.id === id)).toMatchObject({
      organizations: 1,
      people: 1,
      readPeople: 1,
      sendsEmail: false,
    });
  });

  it('メールを選択したときだけ、メールを送信待ちに積む', async () => {
    const store = await createTestStore(api);
    const operator = await createOperator('admin');
    await publish(operator, store, randomUUID(), true);
    expect(
      await api.db.alert_deliveries.findMany({
        where: { organization_id: store.organizationId },
        orderBy: { channel: 'asc' },
        select: { channel: true, status: true },
      }),
    ).toEqual([
      { channel: 'email', status: 'queued' },
      { channel: 'screen', status: 'sent' },
    ]);
  });

  it('会社名・店舗名の一部で宛先を検索できる。送信は管理者の権限を持つ運営だけ', async () => {
    const name = `検索${randomUUID().slice(0, 6)}`;
    const { store } = await linkedStore(`${name}食堂`);
    const admin = await createOperator('admin');
    const { data } = await admin.call<OrganizationHit[]>(
      'get',
      `/v1/admin/announcements/organizations?q=${encodeURIComponent(name)}`,
    );
    expect(data).toEqual([
      { id: store.organizationId, name: 'テスト', storeNames: [`${name}食堂`] },
    ]);
    const support = await createOperator('support');
    expect((await publish(support, store, randomUUID())).status).toBe(404);
  });
});
