import { randomUUID } from 'node:crypto';
import type {
  AgreementDocument,
  AlertContactResult,
  ChangeRequestReview,
  DisputeReview,
  SetupStatus,
  StoreCandidate,
  StoreFloor,
  StoreHours,
  StoreLinks,
  StorePage,
  TrialReservation,
  VerificationReview,
  VerificationState,
} from '@shared/contracts/stores';
import { env } from '../../src/core/config/env';
import { ContactGateway } from '../../src/v1/business/stores/contact-gateway';
import { DocumentFiles } from '../../src/v1/business/stores/document-files';
import { VerificationService } from '../../src/v1/business/stores/verification.service';
import { startTestApi, type Caller, type TestApi } from './support/api';
import { createTestUser, type TestUser } from './support/auth';
import {
  createTestRestaurant,
  createTestStore,
  nameTestUser,
  passSecondFactor,
} from './support/store';

let api: TestApi;
/** 電話による本人確認を提供できる環境か。既定では、発信する送信サービスの設定が無い */
const setCallReady = (isReady: boolean) =>
  Object.assign(api.get(ContactGateway), { isReady });
beforeAll(async () => {
  api = await startTestApi();
});
beforeEach(() => setCallReady(true));
afterAll(() => api?.close());

type Person = TestUser & { call: Caller };
const login = (): Person => {
  const user = createTestUser();
  return {
    ...user,
    call: api.caller({ authorization: `Bearer ${user.token}` }),
  };
};
let phoneSeed = 10_000_000 + Math.floor(Math.random() * 80_000_000);
/** 取り込み済みの店。電話は «店が登録するより前から» 第三者の出どころにある */
async function createRestaurantWithPhone(phone = `+813${phoneSeed++}`) {
  const name = `鉄板 ${randomUUID().slice(0, 8)}`;
  const restaurantId = await createTestRestaurant(api, name);
  await api.db.$executeRaw`
    INSERT INTO restaurant_links (restaurant_id, kind, value, source, fetched_at)
    VALUES (${restaurantId}::uuid, 'phone', ${phone}, 'official_site', now() - interval '30 days')`;
  return { name, restaurantId, phone };
}
/** 事業者と店を作る。はじめての設定の入口 */
async function openStore(restaurantId: string | null, person = login()) {
  await passSecondFactor(api, person);
  const organizationId = randomUUID();
  const organizations = '/v1/business/organizations';
  await person.call('post', organizations, {
    id: organizationId,
    name: 'テスト商店',
    memberName: '佐藤',
  });
  const storeId = randomUUID();
  const created = await person.call(
    'post',
    `${organizations}/${organizationId}/stores`,
    restaurantId
      ? { id: storeId, restaurantId }
      : { id: storeId, displayName: '名前のない店' },
  );
  expect(created.status).toBe(201);
  const path = (suffix: string) => `/v1/business/stores/${storeId}${suffix}`;
  return { person, organizationId, storeId, path };
}
async function verifyByPhone(store: Awaited<ReturnType<typeof openStore>>) {
  const { call } = store.person;
  const started = await call<VerificationState>(
    'post',
    store.path('/verification'),
    { method: 'phone_call' },
  );
  expect(started.status).toBe(201);
  const { id, mockCode } = started.data.current!;
  return call<VerificationState>(
    'post',
    store.path(`/verification/${id}/code`),
    { code: mockCode },
  );
}
/** 書類を提出する。中身は先頭の数バイトで種類を判定される */
function sendDocument(
  store: Awaited<ReturnType<typeof openStore>>,
  body: Buffer = Buffer.concat([
    Buffer.from('%PDF-1.7\n'),
    Buffer.alloc(2000, 32),
  ]),
) {
  const upload = api.caller({
    authorization: `Bearer ${store.person.token}`,
    'content-type': 'application/pdf',
  });
  return upload<VerificationState>(
    'post',
    store.path('/verification/documents'),
    body,
  );
}
async function createOperator(role: 'support' | 'admin'): Promise<Person> {
  const operator = login();
  await api.db.operators.create({ data: { user_id: operator.userId, role } });
  await passSecondFactor(api, operator);
  return operator;
}
const evening = { openMinute: 17 * 60, closeMinute: 25 * 60 };
const lunch = { openMinute: 11 * 60, closeMinute: 14 * 60 };
const HOURS = {
  week: [[], [evening], ...Array.from({ length: 5 }, () => [lunch, evening])],
  lastOrderFoodMinutes: 60,
  lastOrderDrinkMinutes: 30,
  holidayRule: 'as_weekday',
  isReceptionSame: true,
  lastEntryMinutesBefore: 120,
};

describe('はじめての設定', () => {
  it('店を選ぶ → 電話で確かめる → 時間・席・受け方・知らせ・お試し → 公開 → 客に見える', async () => {
    const target = await createRestaurantWithPhone();
    const me = login();
    const national = `03-${target.phone.slice(4, 8)}-${target.phone.slice(8)}`;
    const byPhone = await me.call<StoreCandidate[]>(
      'get',
      `/v1/business/store-candidates?phone=${encodeURIComponent(national)}`,
    );
    expect(byPhone.data).toEqual([
      {
        id: target.restaurantId,
        name: target.name,
        address: '東京都',
        hasPhone: true,
        isVerifiedByOther: false,
      },
    ]);
    const byName = await me.call<StoreCandidate[]>(
      'get',
      `/v1/business/store-candidates?name=${encodeURIComponent(target.name)}`,
    );
    expect(byName.data.map((row) => row.id)).toEqual([target.restaurantId]);

    const store = await openStore(target.restaurantId, me);
    const status = async () =>
      (await me.call<SetupStatus>('get', store.path('/setup'))).data;
    expect((await status()).next).toBe('verify');

    // 確かめる前に入れた営業時間は、店の中の下書き。客の表には 1 行も書かない
    const before = await me.call<StoreHours>('get', store.path('/hours'));
    expect(before.data).toMatchObject({ source: 'none', isPublic: false });
    const saved = await me.call<StoreHours>('put', store.path('/hours'), {
      ...HOURS,
      revision: before.data.revision,
    });
    expect(saved.status).toBe(200);
    expect(saved.data.periods.map((period) => period.lastEntryMinute)).toEqual(
      expect.arrayContaining([12 * 60, 23 * 60]),
    );
    const publicHours = () =>
      api.db.restaurant_opening_hours.findMany({
        where: { restaurant_id: target.restaurantId, source: 'owner' },
        orderBy: [{ day_of_week: 'asc' }, { opens_at: 'asc' }],
      });
    expect(await publicHours()).toEqual([]);
    const stale = await me.call('put', store.path('/hours'), {
      ...HOURS,
      revision: before.data.revision,
    });
    expect(stale.code).toBe('EDITED_BY_OTHERS');

    const verified = await verifyByPhone(store);
    expect(verified.data).toMatchObject({ status: 'verified', current: null });
    const rows = await publicHours();
    expect(rows).toHaveLength(11);
    expect(rows[0]).toMatchObject({ day_of_week: 1, crosses_midnight: true });
    expect(rows[0].closes_at.toISOString().slice(11, 16)).toBe('01:00');

    const documents = await me.call<AgreementDocument[]>(
      'get',
      store.path('/setup/agreements'),
    );
    const agreement = {
      documents: documents.data.map(({ kind, version }) => ({ kind, version })),
      signerName: '佐藤 花子',
      isAuthorized: true,
    };
    const old = { ...agreement.documents[0], version: '1999-01' };
    expect(
      (
        await me.call('post', store.path('/setup/agreements'), {
          ...agreement,
          documents: [old],
        })
      ).code,
    ).toBe('EDITED_BY_OTHERS');
    expect(
      (await me.call('post', store.path('/setup/agreements'), agreement))
        .status,
    ).toBe(204);

    // 席も受け方もまだ。公開しようとすると、足りないものが返る
    const early = await me.call('post', store.path('/setup/publish'));
    expect(early).toMatchObject({ status: 409, code: 'NOT_READY_TO_PUBLISH' });

    const seats = {
      counterSeats: 6,
      tablesOfTwo: 2,
      tablesOfFour: 3,
      privateRooms: 1,
    };
    expect(
      (await me.call('post', store.path('/setup/seats'), seats)).status,
    ).toBe(204);
    expect(
      (await me.call('post', store.path('/setup/seats'), seats)).code,
    ).toBe('ALREADY_EXISTS');
    const floor = await me.call<StoreFloor>('get', store.path('/floor'));
    // カウンターは «同じ時間に何組か座る» 1 つの卓
    expect(floor.data.tables).toHaveLength(7);
    expect(new Set(floor.data.seatTypes.map((type) => type.kind))).toEqual(
      new Set(['counter', 'table', 'private_room']),
    );

    expect(
      (
        await me.call('post', store.path('/setup/reception'), {
          businessType: 'izakaya',
          webConfirmMode: 'instant',
          webMaxParty: 6,
          webLeadMinutes: 120,
        })
      ).status,
    ).toBe(204);

    const contact = await me.call<AlertContactResult>(
      'post',
      store.path('/setup/contacts'),
      { email: me.email.toUpperCase() },
    );
    expect(contact.data).toMatchObject({
      mockCode: null,
      contact: { isVerified: true, isMine: true },
    });
    const other = await me.call<AlertContactResult>(
      'post',
      store.path('/setup/contacts'),
      { email: 'shop@example.com' },
    );
    expect(other.data.contact.isVerified).toBe(false);
    const contactPath = store.path(
      `/setup/contacts/${other.data.contact.id}/code`,
    );
    const wrong = other.data.mockCode === '000000' ? '000001' : '000000';
    expect((await me.call('post', contactPath, { code: wrong })).code).toBe(
      'VERIFICATION_CODE_WRONG',
    );
    expect(
      (await me.call('post', contactPath, { code: other.data.mockCode }))
        .status,
    ).toBe(204);

    const trial = await me.call<TrialReservation>(
      'post',
      store.path('/setup/trial'),
    );
    expect(trial.status).toBe(201);
    expect(trial.data.tableNames.length).toBeGreaterThan(0);
    const ready = await status();
    expect(ready).toMatchObject({
      next: null,
      businessType: 'izakaya',
      publish: { isPublished: false, canPublish: true },
      trial: { id: trial.data.id },
    });
    expect(ready.steps.every((step) => step.state === 'done')).toBe(true);
    await me.call('delete', store.path('/setup/trial'));
    const finished = await status();
    expect(finished.trial).toBeNull();
    expect(finished.next).toBeNull();

    expect((await me.call('post', store.path('/setup/publish'))).status).toBe(
      204,
    );
    expect((await status()).publish.isPublished).toBe(true);
    // 公開した時点で、案内できる URL がある
    const links = await me.call<StoreLinks>(
      'get',
      store.path('/booking-links'),
    );
    expect(links.data.slug).toBe(links.data.suggestedSlug);
    const guest = await api.caller()(
      'get',
      `/v1/restaurants/${target.restaurantId}/booking?partySize=2`,
    );
    expect(guest.status).toBe(200);
    expect(guest.data).toMatchObject({ state: 'open', maxParty: 6 });
    const page = await me.call<StorePage>('get', store.path('/page'));
    expect(page.data).toMatchObject({
      isPublic: true,
      basic: { phone: target.phone },
    });
  });

  it('約束は、いま二段階を通したばかりの本人だけができる', async () => {
    const { restaurantId } = await createRestaurantWithPhone();
    const store = await openStore(restaurantId);
    await api.db.member_sessions.deleteMany({
      where: { user_id: store.person.userId },
    });
    const reply = await store.person.call(
      'post',
      store.path('/setup/agreements'),
      {
        documents: [{ kind: 'terms', version: 'x' }],
        signerName: '佐藤',
        isAuthorized: true,
      },
    );
    expect(reply.code).toMatch(/SECOND_FACTOR/);
  });
});

describe('本人確認', () => {
  it('番号は 5 回まで。同時に試しても 5 回を超えない', async () => {
    const { restaurantId } = await createRestaurantWithPhone();
    const store = await openStore(restaurantId);
    const { call } = store.person;
    const started = await call<VerificationState>(
      'post',
      store.path('/verification'),
      { method: 'phone_call' },
    );
    const { id, mockCode } = started.data.current!;
    const wrong = mockCode === '111111' ? '222222' : '111111';
    const replies = await Promise.all(
      Array.from({ length: 9 }, () =>
        call('post', store.path(`/verification/${id}/code`), { code: wrong }),
      ),
    );
    const codes = replies.map((reply) => reply.code);
    expect(
      codes.filter((code) => code === 'VERIFICATION_CODE_WRONG'),
    ).toHaveLength(5);
    // 正しい番号でも、もう通らない
    const late = await call('post', store.path(`/verification/${id}/code`), {
      code: mockCode,
    });
    expect(late.code).toBe('VERIFICATION_CODE_EXPIRED');
    const again = await call('post', store.path('/verification'), {
      method: 'phone_call',
    });
    expect([again.status, again.code]).toEqual([429, 'TOO_MANY_REQUESTS']);
  });

  it('電話を頼めるのは 1 日 3 回まで。送り直すと前の番号は使えない', async () => {
    const { restaurantId } = await createRestaurantWithPhone();
    const store = await openStore(restaurantId);
    const start = () =>
      store.person.call<VerificationState>(
        'post',
        store.path('/verification'),
        { method: 'phone_call' },
      );
    const first = await start();
    expect(first.data.codeRequestsLeft).toBe(2);
    await start();
    const old = first.data.current!;
    const reply = await store.person.call(
      'post',
      store.path(`/verification/${old.id}/code`),
      { code: old.mockCode },
    );
    expect(reply.code).toBe('VERIFICATION_CODE_EXPIRED');
    expect((await start()).data.codeRequestsLeft).toBe(0);
    expect((await start()).status).toBe(429);
  });

  it('店が自分で入れた番号や、登録の後に取り込んだ番号には掛けない', async () => {
    const restaurantId = await createTestRestaurant(api, '番号の無い店');
    const store = await openStore(restaurantId);
    const insert = (source: string) => api.db.$executeRaw`
      INSERT INTO restaurant_links (restaurant_id, kind, value, source, fetched_at)
      VALUES (${restaurantId}::uuid, 'phone', ${`+819${phoneSeed++}0`}, ${source}, now() + interval '1 minute')`;
    await insert('official_site');
    await insert('user');
    const state = await store.person.call<VerificationState>(
      'get',
      store.path('/verification'),
    );
    const byMethod = Object.fromEntries(
      state.data.methods.map((method) => [method.method, method]),
    );
    expect(byMethod.phone_call).toMatchObject({
      isAvailable: false,
      reason: 'no_phone',
    });
    expect(byMethod.document.isAvailable).toBe(true);
    const reply = await store.person.call('post', store.path('/verification'), {
      method: 'phone_call',
    });
    expect(reply.code).toBe('VERIFICATION_METHOD_UNAVAILABLE');
  });

  it.each([
    ['固定電話', () => `+813${phoneSeed++}`],
    ['携帯電話', () => `+8190${phoneSeed++}`],
  ])(
    '#2267 発信の設定が無い環境では、電話の方法を出さない。店舗の電話が%sでも、書類で完了できる',
    async (_, phone) => {
      setCallReady(false);
      const { restaurantId } = await createRestaurantWithPhone(phone());
      const store = await openStore(restaurantId);
      const read = async () =>
        (
          await store.person.call<VerificationState>(
            'get',
            store.path('/verification'),
          )
        ).data;
      expect(await read()).toMatchObject({
        methods: [
          { method: 'website', isAvailable: false, reason: 'no_website' },
          { method: 'document', isAvailable: true, reason: null },
        ],
      });
      const start = (method: string) =>
        store.person.call('post', store.path('/verification'), { method });
      expect((await start('phone_call')).code).toBe(
        'VERIFICATION_METHOD_UNAVAILABLE',
      );
      expect((await start('sms')).status).toBe(400);

      const sent = await sendDocument(store);
      expect(sent.data.current).toMatchObject({
        method: 'document',
        status: 'in_review',
      });
      const operator = await createOperator('support');
      await operator.call(
        'post',
        `/v1/admin/verifications/${sent.data.current!.id}/decision`,
        { decision: 'approve' },
      );
      expect((await read()).status).toBe('verified');
    },
  );

  it('#2267 過去の方法でコードの入力を待っていた申請は、期限切れとして返す', async () => {
    const { restaurantId } = await createRestaurantWithPhone();
    const store = await openStore(restaurantId);
    await api.db.store_verifications.create({
      data: {
        store_id: store.storeId,
        method: 'sms',
        code_hash: 'x',
        code_expires_at: new Date(Date.now() - 60_000),
        requested_by: store.person.userId,
      },
    });
    const { data } = await store.person.call<VerificationState>(
      'get',
      store.path('/verification'),
    );
    expect(data.current).toMatchObject({ status: 'expired', mockCode: null });
    expect((await sendDocument(store)).data.current).toMatchObject({
      method: 'document',
    });
  });

  it('同じ店を 2 社が確かめたら、先の店はそのまま。運営が移すと前の店のネット受付が止まる', async () => {
    const { restaurantId } = await createRestaurantWithPhone();
    const first = await openStore(restaurantId);
    const second = await openStore(restaurantId);
    expect((await verifyByPhone(first)).data.status).toBe('verified');
    await api.db.store_settings.update({
      where: { store_id: first.storeId },
      data: { web_enabled: true },
    });

    const claim = await verifyByPhone(second);
    expect(claim.data).toMatchObject({
      status: 'pending',
      dispute: { side: 'claimant', status: 'open' },
    });
    const current = await first.person.call<VerificationState>(
      'get',
      first.path('/verification'),
    );
    expect(current.data).toMatchObject({
      status: 'verified',
      dispute: { side: 'current', status: 'open' },
    });

    const support = await createOperator('support');
    const list = await support.call<DisputeReview[]>(
      'get',
      '/v1/admin/disputes',
    );
    const dispute = list.data.find(
      (row) => row.claimant.id === second.storeId,
    )!;
    expect(dispute.current.id).toBe(first.storeId);
    expect(dispute).toMatchObject({
      currentDocumentId: null,
      claimantDocumentId: null,
    });
    const pageOf = async () =>
      (await first.person.call<StorePage>('get', first.path('/page'))).data
        .disputeRespondBy;
    expect(await pageOf()).toBe(dispute.respondBy);
    // 確認済みの店舗でも、申請が出ている間は書類を提出できる。確認済みの状態と店舗ページは変わらない
    const defended = await sendDocument(first);
    expect(defended.status).toBe(201);
    expect(defended.data).toMatchObject({
      status: 'verified',
      dispute: { side: 'current', documentSentAt: expect.any(String) },
    });
    expect(await pageOf()).toBeNull();
    const waiting = await support.call<VerificationReview[]>(
      'get',
      '/v1/admin/verifications',
    );
    expect(waiting.data.map((row) => row.store.id)).not.toContain(
      first.storeId,
    );
    const withDocument = await support.call<DisputeReview[]>(
      'get',
      '/v1/admin/disputes',
    );
    const { currentDocumentId } = withDocument.data.find(
      (row) => row.id === dispute.id,
    )!;
    const opened = await support.call<{ url: string }>(
      'get',
      `/v1/admin/verifications/${currentDocumentId}/document`,
    );
    expect(opened.data.url).toMatch(/^(data:application\/pdf|https?:)/);
    const decide = `/v1/admin/disputes/${dispute.id}/decision`;
    const move = { decision: 'move', note: '営業許可証で確かめた' };
    expect((await support.call('post', decide, move)).status).toBe(404);
    const admin = await createOperator('admin');
    expect((await admin.call('post', decide, move)).status).toBe(204);
    expect((await admin.call('post', decide, move)).code).toBe(
      'VERIFICATION_NOT_PENDING',
    );
    // 対応済みの一覧に、決定した担当者の氏名と日時を返す
    await nameTestUser(api, admin.userId, '山田 太郎');
    const handled = await support.call<DisputeReview[]>(
      'get',
      '/v1/admin/disputes?status=done&limit=100',
    );
    expect(handled.data.find((row) => row.id === dispute.id)).toMatchObject({
      status: 'moved',
      reviewedAt: expect.any(String) as string,
      reviewedByName: '山田 太郎',
    });
    const closed = await api.db.store_verifications.findUniqueOrThrow({
      where: { id: currentDocumentId! },
      select: { status: true },
    });
    expect(closed.status).toBe('rejected');
    const stores = await api.db.stores.findMany({
      where: { restaurant_id: restaurantId },
      select: {
        id: true,
        verification_status: true,
        store_settings: { select: { web_enabled: true } },
      },
    });
    const of = (id: string) => stores.find((row) => row.id === id)!;
    expect(of(second.storeId).verification_status).toBe('verified');
    expect(of(first.storeId)).toMatchObject({
      verification_status: 'rejected',
      store_settings: { web_enabled: false },
    });
  });

  it('書類は運営が見て決める。見た人が残り、返した理由が店に出る', async () => {
    const { restaurantId } = await createRestaurantWithPhone();
    const store = await openStore(restaurantId);
    expect((await sendDocument(store, Buffer.from('<script>'))).status).toBe(
      422,
    );
    const sent = await sendDocument(store);
    expect(sent.status).toBe(201);
    expect(sent.data.current).toMatchObject({
      method: 'document',
      status: 'in_review',
    });

    const operator = await createOperator('support');
    // 運営でない人には、口があることも教えない
    expect(
      (await store.person.call('get', '/v1/admin/verifications')).status,
    ).toBe(404);
    const review = async () =>
      (
        await operator.call<VerificationReview[]>(
          'get',
          '/v1/admin/verifications',
        )
      ).data.find((row) => row.store.id === store.storeId);
    const first = (await review())!;
    expect(first).toMatchObject({ hasDocument: true, previousCount: 0 });
    const opened = await operator.call<{ url: string }>(
      'get',
      `/v1/admin/verifications/${first.id}/document`,
    );
    expect(opened.data.url).toMatch(/^(data:application\/pdf|https?:)/);
    expect(
      await api.db.audit_logs.count({
        where: { store_id: store.storeId, action: 'store.document_opened' },
      }),
    ).toBe(1);
    const decide = (id: string, body: object) =>
      operator.call('post', `/v1/admin/verifications/${id}/decision`, body);
    await decide(first.id, { decision: 'reject', rejectCode: 'unreadable' });
    await nameTestUser(api, operator.userId, '佐々木 花子');
    const handled = await operator.call<VerificationReview[]>(
      'get',
      '/v1/admin/verifications?status=done&limit=100',
    );
    expect(handled.data.find((row) => row.id === first.id)).toMatchObject({
      status: 'rejected',
      reviewedAt: expect.any(String) as string,
      reviewedByName: '佐々木 花子',
    });
    const state = await store.person.call<VerificationState>(
      'get',
      store.path('/verification'),
    );
    expect(state.data).toMatchObject({
      status: 'rejected',
      current: { status: 'rejected', rejectCode: 'unreadable' },
    });

    await sendDocument(store);
    const next = (await review())!;
    expect(next.previousCount).toBe(1);
    expect((await decide(next.id, { decision: 'approve' })).status).toBe(204);
    const done = await store.person.call<VerificationState>(
      'get',
      store.path('/verification'),
    );
    expect(done.data.status).toBe('verified');
    // 登録の申請が出ていない確認済みの店舗は、書類を受け付けない
    expect((await sendDocument(store)).code).toBe('STORE_ALREADY_VERIFIED');
  });

  it('保存期限を過ぎた書類は削除する。削除に失敗した書類は、次の回にやり直す', async () => {
    const { restaurantId } = await createRestaurantWithPhone();
    const store = await openStore(restaurantId);
    const sent = await sendDocument(store);
    const { id } = sent.data.current!;
    const read = () =>
      api.db.store_verifications.findUniqueOrThrow({
        where: { id },
        select: { document_path: true, purged_at: true },
      });
    const verification = api.get(VerificationService);
    await verification.purgeDocuments();
    expect((await read()).document_path).not.toBeNull();

    await api.db.store_verifications.update({
      where: { id },
      data: { purge_after: new Date(Date.now() - 1000) },
    });
    const files = api.get(DocumentFiles);
    const remove = jest.spyOn(files, 'remove').mockResolvedValueOnce(false);
    expect(await verification.purgeDocuments()).toBe(0);
    expect(await read()).toMatchObject({
      document_path: expect.any(String),
      purged_at: null,
    });
    remove.mockRestore();
    const { document_path: path } = await read();
    expect(await verification.purgeDocuments()).toBe(1);
    expect(await read()).toEqual({
      document_path: null,
      purged_at: expect.any(Date),
    });
    expect(await files.open(path!)).toBeNull();
  });

  it('書類の削除は、定期の呼び出しだけが使える', async () => {
    const purge = () =>
      api.caller()('post', '/internal/stores/documents/purge');
    expect((await purge()).status).toBe(200);
    // 手元の URL の間はトークンを確かめない（OIDCGuard）。配備先の URL に替えて確かめる
    const url = jest.replaceProperty(
      env,
      'CLOUD_RUN_URL',
      'https://api.example.com',
    );
    expect((await purge()).status).toBe(401);
    url.restore();
  });

  it('店舗マスターに無い店は、運営が作る。入れておいた紹介と時間が、そのまま客に出る', async () => {
    const store = await openStore(null);
    const { call } = store.person;
    const page = await call<StorePage>('get', store.path('/page'));
    const basic = {
      ...page.data.basic,
      displayName: '新しい酒場',
      headline: '炭火と日本酒',
      nameEn: 'New Sakaba',
      paymentMethods: ['cash'],
      budgetDinnerAmount: 5000,
    };
    const savedPage = await call<StorePage>('put', store.path('/page'), basic);
    expect(savedPage.data).toMatchObject({
      isPublic: false,
      basic: { headline: '炭火と日本酒', lockNo: 1 },
    });
    const hours = await call<StoreHours>('get', store.path('/hours'));
    await call('put', store.path('/hours'), {
      ...HOURS,
      revision: hours.data.revision,
    });
    const request = {
      name: '新しい酒場',
      address: '東京都台東区 1-1',
      phone: '03-9999-0000',
      note: null,
    };
    const sent = await call<VerificationState>(
      'post',
      store.path('/new-restaurant'),
      request,
    );
    expect(sent.data).toMatchObject({
      status: 'pending',
      newRestaurant: { status: 'pending', name: '新しい酒場' },
    });
    expect(
      (await call('post', store.path('/new-restaurant'), request)).code,
    ).toBe('CHANGE_REQUEST_PENDING');

    const operator = await createOperator('support');
    const list = await operator.call<ChangeRequestReview[]>(
      'get',
      '/v1/admin/change-requests',
    );
    const row = list.data.find((item) => item.store.id === store.storeId)!;
    const decide = `/v1/admin/change-requests/${row.id}/decision`;
    expect(
      (await operator.call('post', decide, { decision: 'approve' })).code,
    ).toBe('LOCATION_REQUIRED');
    const approved = await operator.call('post', decide, {
      decision: 'approve',
      latitude: 35.71,
      longitude: 139.78,
    });
    expect(approved.status).toBe(204);

    const after = await call<StorePage>('get', store.path('/page'));
    expect(after.data).toMatchObject({
      isPublic: true,
      basic: { headline: '炭火と日本酒', nameEn: 'New Sakaba' },
      master: {
        name: '新しい酒場',
        lockedFields: ['name', 'address', 'location'],
      },
    });
    const { restaurant_id: restaurantId } =
      await api.db.stores.findUniqueOrThrow({ where: { id: store.storeId } });
    const restaurant = await api.db.restaurants.findUniqueOrThrow({
      where: { id: restaurantId! },
    });
    expect(restaurant.google_place_id).toBe(`manual:${restaurantId}`);
    expect(
      await api.db.restaurant_opening_hours.count({
        where: { restaurant_id: restaurantId!, source: 'owner' },
      }),
    ).toBe(11);
  });

  it('練習用の店は、本人確認も «新しい店» もできない', async () => {
    const demo = await createTestStore(api, { isDemo: true });
    await passSecondFactor(api, demo.owner);
    const state = await demo.owner.call<VerificationState>(
      'get',
      demo.path('/verification'),
    );
    expect(state.data.methods.every((method) => !method.isAvailable)).toBe(
      true,
    );
    const publish = await demo.owner.call('post', demo.path('/setup/publish'));
    expect(publish.code).toBe('NOT_READY_TO_PUBLISH');
  });
});
