import { randomUUID } from 'node:crypto';
import type { ReservationReport } from '@shared/contracts/analytics';
import type {
  ExportFile,
  ExportHistory,
  ExportKind,
} from '@shared/contracts/exports';
import { FACT_METRICS, totalFacts } from '@shared/domain/analytics';
import { addDays } from '@shared/domain/serviceDate';
import { readStoreDay } from '../../src/v1/business/analytics/store-day';
import { startTestApi, type TestApi } from './support/api';
import {
  addPastReservation,
  type PastReservation,
} from './support/past-reservation';
import {
  createTestStore,
  passSecondFactor,
  type TestStore,
} from './support/store';

let api: TestApi;
let store: TestStore;
let today: string;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());
beforeEach(async () => {
  store = await createTestStore(api);
  ({ today } = await readStoreDay(api.db, {
    storeId: store.storeId,
    timezone: 'Asia/Tokyo',
  }));
});

const daysAgo = (days: number) => addDays(today, -days);
const past = (serviceDate: string, extra?: PastReservation) =>
  addPastReservation(api, store.storeId, serviceDate, extra);
const send = (kind: ExportKind, body: object, call = store.owner.call) =>
  call<ExportFile>('post', store.path(`/exports/${kind}`), body);
/** CSV を見出しつきの行に戻す。この試験の値には改行も引用符も入れない */
const rowsOf = ({ csv }: ExportFile) => {
  const [head, ...lines] = csv
    .replace(/^\ufeff/, '')
    .trimEnd()
    .split('\r\n')
    .map((line) => line.split(','));
  return lines.map((line) =>
    Object.fromEntries(head.map((name, index) => [name, line[index]])),
  );
};
const period = () => ({ from: daysAgo(7), to: today, reason: '月次の集計' });
const history = async () =>
  (await store.owner.call<ExportHistory>('get', store.path('/exports'))).data
    .items;

describe('データの書き出し', () => {
  it('顧客の情報は、書き出しの権限がある人のファイルにだけ入る。履歴と操作履歴に理由が残る', async () => {
    await past(daysAgo(1), {
      people: 4,
      bill: 12000,
      guest: { name: '見本 花子', phoneE164: '+819012345678' },
    });
    await past(daysAgo(1), { status: 'deleted' });
    await past(daysAgo(8));
    const plain = await send('reservations', period(), store.manager.call);
    expect(plain.status).toBe(200);
    expect(plain.data.rowCount).toBe(1);
    expect(plain.data.csv).not.toContain('見本');
    expect(plain.data.csv).not.toContain('1234');
    expect(plain.data.csv.startsWith('\ufeff')).toBe(true);

    expect(
      (await send('reservations_with_guests', period(), store.manager.call))
        .status,
    ).toBe(403);
    await passSecondFactor(api, store.owner);
    const full = await send('reservations_with_guests', period());
    expect(full.status).toBe(200);
    expect(full.data.csv).toContain('見本 花子');
    expect(full.data.csv).toContain('090-1234-5678');

    expect(await history()).toMatchObject([
      { kind: 'reservations', rowCount: 1, memberName: 'ownerの人' },
      {
        kind: 'reservations',
        from: daysAgo(7),
        to: today,
        reason: '月次の集計',
        rowCount: 1,
        memberName: 'managerの人',
      },
    ]);
    const audits = await api.db.audit_logs.findMany({
      where: { store_id: store.storeId, target_type: 'export' },
      orderBy: { id: 'asc' },
    });
    expect(audits.map(({ action }) => action)).toEqual([
      'report.exported',
      'guest.exported',
    ]);
    // 操作履歴に、だれを書き出したかは残さない
    expect(JSON.stringify(audits.map(({ detail }) => detail))).not.toContain(
      '見本',
    );
  });

  it('二段階認証・理由・期間・役割・端末を確かめる', async () => {
    const guests = await send('guests', { reason: '確認' });
    expect(guests).toMatchObject({ status: 409 });
    expect(JSON.stringify(guests.body)).toContain('SECOND_FACTOR');
    for (const reason of ['', '   ', undefined]) {
      expect((await send('menus', { reason })).status).toBe(400);
    }
    expect(
      (await send('analytics', { ...period(), from: addDays(today, 1) }))
        .status,
    ).toBe(400);
    expect(
      (await send('analytics', { ...period(), from: daysAgo(400) })).status,
    ).toBe(400);
    // 共用端末は、担当者の PIN を確かめるまで 401
    for (const [call, status] of [
      [store.staff.call, 403],
      [store.viewer.call, 403],
      [store.device.call, 401],
    ] as const) {
      expect((await send('menus', { reason: '確認' }, call)).status).toBe(
        status,
      );
    }
    expect(await history()).toEqual([]);
  });

  it('売上の権限がない役割のファイルには、会計額を入れない', async () => {
    await past(daysAgo(1), { bill: 98765 });
    await api.db.role_permission_overrides.create({
      data: {
        organization_id: store.organizationId,
        role: 'manager',
        permission: 'analytics:read_sales',
        allowed: false,
        updated_by: store.owner.userId,
      },
    });
    for (const kind of ['reservations', 'analytics'] as const) {
      const { data } = await send(kind, period(), store.manager.call);
      expect(data.csv).not.toContain('98765');
      expect((await send(kind, period())).data.csv).toContain('98765');
    }
  });

  it('統合した顧客は 1 行にまとめ、来店回数を顧客の画面と同じ数え方にする。削除した顧客は出さない', async () => {
    const guest = (data: object) =>
      api.db.guests.create({
        data: {
          organization_id: store.organizationId,
          name: '見本 太郎',
          ...data,
        },
      });
    const root = await guest({
      visit_count: 5,
      no_show_count: 1,
      imported_visit_count: 10,
      first_visit_at: new Date('2026-03-01T10:00:00Z'),
      last_visit_at: new Date('2026-12-01T16:00:00Z'),
    });
    await guest({
      name: '見本 タロウ',
      phone_e164: '+819012345678',
      merged_into_id: root.id,
      visit_count: 2,
      no_show_count: 1,
      imported_visit_count: 3,
      imported_first_visit_on: new Date('2024-05-05'),
      allergies: ['えび'],
      marketing_opt_in: true,
    });
    await guest({ name: '削除済み', anonymized_at: new Date() });
    await passSecondFactor(api, store.owner);
    const { data } = await send('guests', { reason: '名簿の確認' });
    expect(data.rowCount).toBe(1);
    const [row] = rowsOf(data);
    expect(Object.values(row)).toEqual(
      expect.arrayContaining([
        root.id,
        '見本 太郎',
        '090-1234-5678',
        'えび',
        '18',
        '2024-05-05',
        // 日本時間では翌日
        '2026-12-02',
        '×',
      ]),
    );
  });

  it('日別の実績は、記録のない日も 1 行ずつ並び、合計が «予約の分析» と一致する', async () => {
    await past(daysAgo(1), { people: 4, bill: 12000 });
    await past(daysAgo(1), { people: 2, hour: 25 });
    await past(daysAgo(3), { people: 3, status: 'no_show' });
    await past(daysAgo(3), { people: 3, status: 'cancelled' });
    const { data } = await send('analytics', period());
    const rows = rowsOf(data);
    expect(rows.map((row) => row['日付'])).toEqual(
      [7, 6, 5, 4, 3, 2, 1, 0].map(daysAgo),
    );
    const sum = (name: string) =>
      rows.reduce((total, row) => total + Number(row[name]), 0);
    const { data: report } = await store.owner.call<ReservationReport>(
      'get',
      store.path(`/analytics/reservations?from=${daysAgo(7)}&to=${today}`),
    );
    const totals = totalFacts(report.days);
    expect({
      booked: sum('予約数'),
      visited: sum('来店組数'),
      people: sum('来店人数'),
      cancelled: sum('キャンセル'),
      noShow: sum('無断キャンセル'),
      due: sum('来店日を迎えた予約'),
      sales: sum('売上'),
    }).toEqual({
      booked: FACT_METRICS.booked(totals),
      visited: totals.groups,
      people: totals.people,
      cancelled: totals.cancelled,
      noShow: totals.noShow,
      due: totals.noShowBase,
      sales: totals.sales,
    });
  });

  it('履歴は新しい順に続きを読める。ほかの店舗の履歴は見えない', async () => {
    for (const reason of ['1 回目', '2 回目', '3 回目']) {
      expect((await send('menus', { reason })).status).toBe(200);
    }
    const read = (suffix: string, call = store.owner.call) =>
      call<ExportHistory>('get', store.path(`/exports${suffix}`));
    const first = (await read('?limit=2')).data;
    expect(first.items.map(({ reason }) => reason)).toEqual([
      '3 回目',
      '2 回目',
    ]);
    const { items, nextCursor } = (
      await read(`?limit=2&cursor=${first.nextCursor}`)
    ).data;
    expect(items.map(({ reason }) => reason)).toEqual(['1 回目']);
    expect(nextCursor).toBeNull();
    expect((await read(`?cursor=${randomUUID()}`)).status).toBe(400);
    const other = await createTestStore(api);
    expect((await read('', other.owner.call)).status).toBe(404);
  });
});
