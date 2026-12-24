import { randomUUID } from 'node:crypto';
import type {
  AlertList,
  AlertRecipientResult,
  AlertSettings,
} from '@shared/contracts/alerts';
import { toInstant } from '@shared/domain/serviceDate';
import { AlertDeliveryService } from '../../src/v1/business/alerts/alert-delivery.service';
import { AlertSweepService } from '../../src/v1/business/alerts/alert-sweep.service';
import {
  MessageSender,
  type PracticeSender,
} from '../../src/v1/business/messaging/message-sender';
import { startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';
import {
  addTestMember,
  createTestStore,
  DATE,
  passSecondFactor,
  type TestStore,
} from './support/store';

const MINUTE = 60_000;
const later = (minutes: number) => new Date(Date.now() + minutes * MINUTE);
let api: TestApi;
let box: PracticeSender;
beforeAll(async () => {
  api = await startTestApi();
  box = api.get<PracticeSender>(MessageSender);
});
afterAll(() => api?.close());

const settingsOf = async (store: TestStore) =>
  (
    await store.manager.call<AlertSettings>(
      'get',
      store.path('/alert-settings'),
    )
  ).data;
const addRecipient = async (
  store: TestStore,
  events: string[] = [],
  email = `${randomUUID()}@example.com`,
) => {
  const { data } = await store.manager.call<AlertRecipientResult>(
    'post',
    store.path('/alert-settings/recipients'),
    { email, events },
  );
  const id = data.recipient.id;
  const confirmed = await store.manager.call(
    'post',
    store.path(`/alert-settings/recipients/${id}/code`),
    { code: data.mockCode },
  );
  expect(confirmed.status).toBe(204);
  return { id, email };
};
/** 受付箱に 1 件入れる（ネット予約が入ったときと同じ形） */
const addInbox = async (
  store: TestStore,
  kind: string,
  reservationId: string,
  createdAt = later(-1),
) => {
  const id = randomUUID();
  await api.db.inbox_items.create({
    data: {
      id,
      store_id: store.storeId,
      kind,
      reservation_id: reservationId,
      created_at: createdAt,
    },
  });
  return id;
};
const addReservation = async (store: TestStore) => {
  const command = store.newReservation();
  const reply = await store.manager.call(
    'post',
    store.path('/mutations'),
    store.mutation(command),
  );
  expect(reply.data.results[0].outcome).toBe('applied');
  return command.id;
};
const run = async (at = new Date()) => {
  await api.get(AlertSweepService).collect(at);
  await api.get(AlertDeliveryService).drain(at);
};
const mailsTo = (email: string) =>
  box
    .read(null)
    .filter((mail) => mail.to === email && mail.subject !== '通知の宛先の確認');

describe('通知の設定', () => {
  it('既定のままなら、必ず送る通知の宛先が無いことが分かる。確認するまで宛先にならない', async () => {
    const store = await createTestStore(api);
    const before = await settingsOf(store);
    expect(before.isPractice).toBe(true);
    // 開店 17:00 の 3 時間前
    expect(before.defaultDailyMinute).toBe(14 * 60);
    expect(before.unreachable).toEqual(
      expect.arrayContaining(['reservation.request', 'device.offline']),
    );
    const email = `${randomUUID()}@example.com`;
    const added = await store.manager.call<AlertRecipientResult>(
      'post',
      store.path('/alert-settings/recipients'),
      { email, events: [] },
    );
    expect(added.data.recipient).toMatchObject({ email, isVerified: false });
    expect((await settingsOf(store)).unreachable).toEqual(before.unreachable);

    const url = store.path(
      `/alert-settings/recipients/${added.data.recipient.id}/code`,
    );
    const wrong = added.data.mockCode === '000000' ? '111111' : '000000';
    expect((await store.manager.call('post', url, { code: wrong })).code).toBe(
      'VERIFICATION_CODE_WRONG',
    );
    await store.manager.call('post', url, { code: added.data.mockCode });
    const after = await settingsOf(store);
    expect(after.unreachable).toEqual([]);
    expect(after.recipients).toEqual([
      expect.objectContaining({ email, isVerified: true, isStopped: false }),
    ]);
  });

  it('確認の番号は、同時に 12 回間違えても 5 回までしか照合されない', async () => {
    const store = await createTestStore(api);
    const { data } = await store.manager.call<AlertRecipientResult>(
      'post',
      store.path('/alert-settings/recipients'),
      { email: `${randomUUID()}@example.com`, events: [] },
    );
    const url = store.path(
      `/alert-settings/recipients/${data.recipient.id}/code`,
    );
    const wrong = data.mockCode === '000000' ? '111111' : '000000';
    const codes = await Promise.all(
      Array.from(
        { length: 12 },
        async () =>
          (await store.manager.call('post', url, { code: wrong })).code,
      ),
    );
    expect(
      codes.filter((code) => code === 'VERIFICATION_CODE_WRONG').length,
    ).toBeLessThanOrEqual(5);
    const right = await store.manager.call('post', url, {
      code: data.mockCode,
    });
    expect(right.code).not.toBeNull();
  });

  it('必ず送る通知は停止できず、最後の宛先は外せない', async () => {
    const store = await createTestStore(api);
    const only = await addRecipient(store);
    const rule = (event: string, body: object) =>
      store.manager.call(
        'put',
        store.path(`/alert-settings/rules/${event}`),
        body,
      );
    expect(
      (await rule('reservation.request', { sendsEmail: false })).code,
    ).toBe('ALERT_FIXED');
    // 会社とログインの通知は、店舗の画面から変更できない
    expect((await rule('login.new_device', { sendsEmail: false })).code).toBe(
      'ALERT_FIXED',
    );
    const url = store.path(`/alert-settings/recipients/${only.id}`);
    expect((await store.manager.call('delete', url)).code).toBe(
      'ALERT_UNREACHABLE',
    );
    expect(
      (
        await store.manager.call('put', url, {
          events: ['reservation.new_today'],
        })
      ).code,
    ).toBe('ALERT_UNREACHABLE');
    await addRecipient(store);
    expect((await store.manager.call('delete', url)).status).toBe(204);
  });

  it('変更できるのは店長以上のログインだけ。ほかの店舗の宛先は触れない', async () => {
    const store = await createTestStore(api);
    const other = await createTestStore(api);
    const target = await addRecipient(other);
    const url = '/alert-settings';
    expect((await store.staff.call('get', store.path(url))).code).toBe(
      'PERMISSION_DENIED',
    );
    const manager = await store.device.signIn(store.device.manager);
    expect((await manager('get', store.path(url))).status).toBe(401);
    expect(
      (
        await store.manager.call(
          'put',
          store.path(`${url}/recipients/${target.id}`),
          { events: [] },
        )
      ).code,
    ).toBe('ALERT_RECIPIENT_NOT_FOUND');
  });
});

describe('予約の通知のメール', () => {
  it('1 件につき 1 通。姓だけを書き、電話番号・フルネームは書かない。対応済みのものは送らない', async () => {
    const store = await createTestStore(api);
    const { email } = await addRecipient(store);
    const id = await addReservation(store);
    await addInbox(store, 'new', id);
    const done = await addInbox(
      store,
      'cancelled',
      await addReservation(store),
    );
    await api.db.inbox_items.update({
      where: { id: done },
      data: { status: 'done', handled_at: new Date() },
    });
    await Promise.all([run(), run()]);
    await run();
    const mails = mailsTo(email);
    expect(mails).toHaveLength(1);
    const text = `${mails[0].subject}\n${mails[0].body}`;
    expect(text).toContain('テスト食堂');
    expect(text).toContain('山田');
    expect(text).not.toMatch(/花子|9000000000/);
    expect(text).toContain(`/app/${store.storeId}/inbox`);
  });

  it('3 分以内に同じ予約が続けて変わっても、1 通にまとめる', async () => {
    const store = await createTestStore(api);
    const { email } = await addRecipient(store);
    const id = await addReservation(store);
    await addInbox(store, 'new', id);
    await run();
    await addInbox(store, 'changed', id);
    await run();
    await addInbox(store, 'cancelled', id);
    await run();
    expect(mailsTo(email)).toHaveLength(1);
    await api.get(AlertDeliveryService).drain(later(4));
    expect(mailsTo(email)).toHaveLength(2);
  });

  it('停止した種類・受け取らない宛先・練習用の店舗には送らない', async () => {
    const store = await createTestStore(api);
    const all = await addRecipient(store);
    const some = await addRecipient(store, ['reservation.request']);
    await store.manager.call(
      'put',
      store.path('/alert-settings/rules/reservation.new_later'),
      { sendsEmail: false },
    );
    const id = await addReservation(store);
    await addInbox(store, 'new', id);
    await run();
    expect(mailsTo(all.email)).toHaveLength(0);
    await addInbox(store, 'overlap', id);
    await run();
    expect(mailsTo(all.email)).toHaveLength(1);
    expect(mailsTo(some.email)).toHaveLength(0);

    const demo = await createTestStore(api, { isDemo: true });
    const practice = await addRecipient(demo);
    await addInbox(demo, 'new', await addReservation(demo));
    await run();
    expect(mailsTo(practice.email)).toHaveLength(0);
  });

  it('宛先が見つからないと返ってきたら、その宛先を停止して画面で分かるようにする', async () => {
    const store = await createTestStore(api);
    const email = `${randomUUID()}@bounce.example.com`;
    const id = randomUUID();
    await api.db.alert_recipients.create({
      data: {
        id,
        organization_id: store.organizationId,
        store_id: store.storeId,
        email,
        verified_at: new Date(),
        created_by: store.manager.userId,
      },
    });
    await addInbox(store, 'new', await addReservation(store));
    await run();
    const settings = await settingsOf(store);
    expect(settings.recipients).toEqual([
      expect.objectContaining({ id, isStopped: true }),
    ]);
    expect(settings.unreachable.length).toBeGreaterThan(0);
  });

  it('毎朝の一覧は、開店の 3 時間前に 1 日 1 通', async () => {
    const store = await createTestStore(api);
    const { email } = await addRecipient(store);
    await addReservation(store);
    const sweep = api.get(AlertSweepService);
    const at = (minute: number) => toInstant(DATE, minute, 'Asia/Tokyo');
    const drain = async (minute: number) => {
      await sweep.collectDailyLists(at(minute));
      await api.get(AlertDeliveryService).drain(at(minute));
      return mailsTo(email).length;
    };
    expect(await drain(13 * 60 + 50)).toBe(0);
    expect(await drain(14 * 60)).toBe(1);
    expect(await drain(14 * 60 + 10)).toBe(1);
    const [mail] = mailsTo(email);
    expect(mail.subject).toContain('予約 1件・2名');
    expect(mail.body).toContain('山田');
    expect(mail.body).not.toMatch(/花子|9000000000/);
  });
});

describe('会社とログインの通知', () => {
  it('人を停止すると本人とオーナーに出る。既読にすると数が減る。ほかの人の通知は既読にできない', async () => {
    const store = await createTestStore(api);
    const admin = await addTestMember(api, store.organizationId, 'admin');
    await passSecondFactor(api, admin);
    const url = `/v1/business/organizations/${store.organizationId}/members/${store.staff.memberId}`;
    expect((await admin.call('post', `${url}/suspend`, {})).status).toBe(204);
    const mine = async () =>
      (await store.owner.call<AlertList>('get', '/v1/business/me/alerts')).data;
    const list = await mine();
    expect(list.items).toEqual([
      expect.objectContaining({ event: 'member.changed', isRead: false }),
    ]);
    expect(list.unreadCount).toBe(1);
    const read = (call: typeof store.owner.call) =>
      call('post', '/v1/business/me/alerts/read', { ids: [list.items[0].id] });
    await read(store.manager.call);
    expect((await mine()).unreadCount).toBe(1);
    // 変更した本人には、画面にも出さない
    const own = await admin.call<AlertList>('get', '/v1/business/me/alerts');
    expect(own.data.items).toEqual([]);
    await read(store.owner.call);
    expect((await mine()).unreadCount).toBe(0);
    // 停止された本人は画面に入れないので、メールで分かるようにする
    await run();
    expect(mailsTo(store.staff.email)).toHaveLength(1);
  });

  it('使ったことの無い種類の端末でログインしたら知らせる。同じ種類の端末では知らせない', async () => {
    const store = await createTestStore(api);
    const open = async (agent: string) => {
      const user = createTestUser({ userId: store.owner.userId });
      await api.caller({
        authorization: `Bearer ${user.token}`,
        'user-agent': agent,
      })('get', '/v1/business/me');
    };
    const IPHONE =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
    const WINDOWS =
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';
    const count = () =>
      api.db.alert_deliveries.count({
        where: {
          organization_id: store.organizationId,
          event: 'login.new_device',
          channel: 'screen',
        },
      });
    await open(IPHONE);
    expect(await count()).toBe(0);
    await open(IPHONE.replace('18_1', '18_2'));
    expect(await count()).toBe(0);
    await open(WINDOWS);
    expect(await count()).toBe(1);
  });
});

it('180 日を過ぎた通知の記録だけを削除する', async () => {
  const store = await createTestStore(api);
  const row = (key: string, days: number) => ({
    organization_id: store.organizationId,
    event: 'member.changed',
    channel: 'screen',
    member_id: store.owner.memberId,
    dedupe_key: `${store.storeId}:${key}`,
    status: 'sent',
    created_at: later(-days * 24 * 60),
  });
  await api.db.alert_deliveries.createMany({
    data: [row('old', 181), row('new', 179)],
  });
  await api.get(AlertDeliveryService).purge();
  const left = await api.db.alert_deliveries.findMany({
    where: { organization_id: store.organizationId },
    select: { dedupe_key: true },
  });
  expect(left).toEqual([{ dedupe_key: `${store.storeId}:new` }]);
});
