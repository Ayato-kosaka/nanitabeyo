import { randomUUID } from 'node:crypto';
import type { Snapshot } from '@shared/contracts/ledger';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import type { LedgerState } from '@shared/domain/ledger/types';
import type { BusinessRole } from '@shared/domain/permissions';
import { addDays, toInstant } from '@shared/domain/serviceDate';
import {
  DEVICE_TOKEN_PREFIX,
  hashPin,
  hashSecret,
  newSecret,
  SECRET_VERSION,
} from '../../../src/core/business/secrets';
import type { Caller, TestApi } from './api';
import { createTestUser, type TestUser } from './auth';

const TIME_ZONE = 'Asia/Tokyo';
const newCode = () => randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase();
/** 今日・明日は «当日の締切» や現在時刻で結果が変わる。テストの予約は少し先の日に入れる */
export const DATE = addDays(new Date().toISOString().slice(0, 10), 7);

export type TestMember = TestUser & { memberId: string; call: Caller };
export type TestStore = Awaited<ReturnType<typeof createTestStore>>;

/** 事業者に 1 人足す。`storeId` を渡すとその店だけの担当 */
export async function addTestMember(
  api: TestApi,
  organizationId: string,
  role: BusinessRole,
  storeId: string | null = null,
): Promise<TestMember> {
  const user = createTestUser();
  const memberId = randomUUID();
  await api.db.members.create({
    data: {
      id: memberId,
      organization_id: organizationId,
      user_id: user.userId,
      display_name: `${role}の人`,
      email: user.email,
      member_roles: { create: { role, store_id: storeId } },
    },
  });
  const call = api.caller({ authorization: `Bearer ${user.token}` });
  return { ...user, memberId, call };
}

/** 一般向けのアカウントの表示名を登録する。運営の担当者の氏名にも使う */
export const nameTestUser = (api: TestApi, userId: string, name: string) =>
  api.db.users.create({
    data: {
      id: userId,
      display_name: name,
      username: `o_${userId.slice(0, 8)}`,
      preferred_locale: 'ja',
    },
  });

/** 二段階を «いま通したばかり» にする。強い操作（公開・招待・返金など）の前に呼ぶ */
export async function passSecondFactor(
  api: TestApi,
  user: TestUser,
  at: Date = new Date(),
): Promise<void> {
  await api.db.second_factors.deleteMany({ where: { user_id: user.userId } });
  await api.db.second_factors.create({
    data: {
      user_id: user.userId,
      name: 'テスト',
      secret_enc: Buffer.from('unused'),
      key_version: SECRET_VERSION,
      verified_at: at,
    },
  });
  await api.db.member_sessions.upsert({
    where: { auth_session_id: user.sessionId },
    create: {
      auth_session_id: user.sessionId,
      user_id: user.userId,
      second_factor_at: at,
      second_factor: 'totp',
      expires_at: new Date(at.getTime() + 24 * 3600_000),
    },
    update: { second_factor_at: at, second_factor: 'totp' },
  });
}

/**
 * 営業できる店を 1 つ作る。テストどうしで混ざらないよう、毎回べつの事業者・店・人になる。
 *
 * 店: テーブル T1・T2（1〜4 名）、カウンター C1（1〜2 名）、ディナー 17:00〜23:00・毎日、滞在 120 分。
 * 人: owner / manager / staff / viewer。端末: `device`（PIN なし）と、PIN を通した `operator`。
 */
export async function createTestStore(
  api: TestApi,
  options: { isDemo?: boolean; tables?: number } = {},
) {
  const { db } = api;
  const organizationId = randomUUID();
  const storeId = randomUUID();
  await db.organizations.create({
    data: { id: organizationId, name: 'テスト', created_by: randomUUID() },
  });
  await db.stores.create({
    data: {
      id: storeId,
      organization_id: organizationId,
      display_name: 'テスト食堂',
      timezone: TIME_ZONE,
      is_demo: options.isDemo ?? false,
      store_settings: { create: { web_enabled: true } },
      store_sync: { create: {} },
    },
  });

  const seatTypeId = randomUUID();
  const areaId = randomUUID();
  await db.seat_types.create({
    data: { id: seatTypeId, store_id: storeId, name: 'テーブル' },
  });
  await db.areas.create({
    data: { id: areaId, store_id: storeId, name: 'ホール' },
  });
  const tableIds: string[] = [];
  const names = Array.from(
    { length: options.tables ?? 2 },
    (_, index) => `T${index + 1}`,
  );
  for (const [index, name] of [...names, 'C1'].entries()) {
    const id = randomUUID();
    tableIds.push(id);
    await db.tables.create({
      data: {
        id,
        store_id: storeId,
        area_id: areaId,
        seat_type_id: seatTypeId,
        name,
        max_party: name === 'C1' ? 2 : 4,
        pos_x: 60 + 160 * index,
        pos_y: 60,
        sort_order: index,
      },
    });
  }
  const servicePeriodId = randomUUID();
  await db.service_periods.create({
    data: {
      id: servicePeriodId,
      store_id: storeId,
      name: 'ディナー',
      days_of_week: [0, 1, 2, 3, 4, 5, 6],
      start_minute: 17 * 60,
      end_minute: 23 * 60,
      last_entry_minute: 21 * 60,
    },
  });

  const member = (role: BusinessRole) =>
    addTestMember(api, organizationId, role);
  const [owner, manager, staff, viewer] = [
    await member('owner'),
    await member('manager'),
    await member('staff'),
    await member('viewer'),
  ];

  const deviceToken = newSecret(DEVICE_TOKEN_PREFIX);
  const device = await db.devices.create({
    data: {
      store_id: storeId,
      name: 'レジ横の端末',
      registered_by: manager.userId,
      token_hash: hashSecret(deviceToken),
      last_seen_at: new Date(),
    },
    select: { id: true },
  });
  const deviceHeaders = { authorization: `Device ${deviceToken}` };
  const people = [
    { id: randomUUID(), name: '店長', role: 'manager', pin: '481592' },
    { id: randomUUID(), name: 'ホール', role: 'staff', pin: '4815' },
  ] as const;
  for (const { id, name, role, pin } of people) {
    await db.staff.create({
      data: {
        id,
        store_id: storeId,
        name,
        role,
        pin_hash: hashPin(id, pin),
        pin_key_version: SECRET_VERSION,
      },
    });
  }

  const path = (suffix: string) => `/v1/business/stores/${storeId}${suffix}`;
  const at = (hour: number, minute = 0, date = DATE) =>
    toInstant(date, hour * 60 + minute, TIME_ZONE).getTime();

  return {
    organizationId,
    storeId,
    path,
    at,
    /** 並びは T1, T2, …, C1 */
    tableIds,
    seatTypeId,
    servicePeriodId,
    owner,
    manager,
    staff,
    viewer,
    device: {
      id: device.id,
      token: deviceToken,
      /** PIN を入れていない端末 */
      call: api.caller(deviceHeaders),
      staff: people[1],
      manager: people[0],
      /** PIN を通して、その人として呼べるようにする */
      signIn: async (
        person: { id: string; pin: string },
        headers: Record<string, string> = {},
      ): Promise<Caller> => {
        const reply = await api.caller(deviceHeaders)<{ token: string }>(
          'post',
          path('/staff-session'),
          { staffId: person.id, pin: person.pin },
        );
        if (reply.status !== 200) throw new Error(`PIN: ${reply.code}`);
        return api.caller({
          ...deviceHeaders,
          ...headers,
          'x-staff-session': reply.data.token,
        });
      },
    },
    /** 台帳の操作 1 件を /mutations に送るときの本文 */
    mutation: (
      command: LedgerCommand,
      extra: {
        mutationId?: string;
        serviceDate?: string;
        occurredMs?: number;
        actor?: { kind: string; id: string | null; name: string | null };
      } = {},
    ) => ({
      mutations: [
        {
          mutationId: randomUUID(),
          deviceSeq: 1,
          v: 1,
          serviceDate: DATE,
          occurredMs: Date.now(),
          actor: { kind: 'staff', id: null, name: null },
          ...extra,
          command,
        },
      ],
    }),
    /** 電話で受けた予約を作る操作 */
    newReservation: (
      extra: Partial<
        Extract<LedgerCommand, { type: 'reservation.create' }>
      > = {},
    ): Extract<LedgerCommand, { type: 'reservation.create' }> => ({
      type: 'reservation.create',
      id: randomUUID(),
      code: newCode(),
      source: 'phone',
      startMs: at(18),
      partySize: 2,
      details: { guestName: '山田 花子', guestPhoneE164: '+819000000000' },
      ...extra,
    }),
    readLedger: async (date = DATE): Promise<LedgerState> => {
      const reply = await manager.call<Snapshot>(
        'get',
        path(`/snapshot?date=${date}`),
      );
      if (reply.status !== 200) throw new Error(`snapshot: ${reply.code}`);
      return reply.data.state;
    },
  };
}

/** 店舗マスターの店（`restaurants`）。ID を返す */
export async function createTestRestaurant(
  api: TestApi,
  name: string,
): Promise<string> {
  const id = randomUUID();
  await api.db.$executeRaw`
    INSERT INTO restaurants (id, google_place_id, name, name_language_code, latitude, longitude, address)
    VALUES (${id}::uuid, ${id}, ${name}, 'ja', 35.7, 139.8, '東京都')`;
  return id;
}

/** 店舗ページの公開・非公開。本人確認の承認と、画面の «一時的に非公開にする» が書く行と同じ */
export async function setPageVisibility(
  api: TestApi,
  { storeId, restaurantId }: { storeId: string; restaurantId: string },
  isPublished: boolean,
): Promise<void> {
  const owner = { restaurant_id: restaurantId, owner_store_id: storeId };
  await api.db.restaurant_profiles.upsert({
    where: { restaurant_id_owner_store_id: owner },
    create: { ...owner, is_published: isPublished, updated_by: randomUUID() },
    update: { is_published: isPublished },
  });
}
