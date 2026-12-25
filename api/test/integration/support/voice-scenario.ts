import { randomUUID } from 'node:crypto';
import type { BusinessPermission } from '@shared/domain/permissions';
import { toInstant, toServiceTime } from '@shared/domain/serviceDate';
import {
  SAMPLE_STORE,
  SAMPLE_TABLES,
  type VoiceLedger,
  type VoiceMessage,
  type VoiceSession,
  type VoiceStore,
} from '@shared/domain/voice';
import type { MockReservation } from '@shared/domain/voice/mockLedger';
import {
  CALLER,
  type Scenario,
  SCENARIO_NOW,
} from '@shared/domain/voice/scenarios';
import {
  spyOn,
  type Write,
} from '../../../../shared/domain/voice/__tests__/audit';
import type {
  LedgerView,
  Played,
} from '../../../../shared/domain/voice/__tests__/runScenario';
import type { StoreContext } from '../../../src/core/business';
import { LedgerClock, LedgerWriter } from '../../../src/core/ledger';
import { VoiceLedgers } from '../../../src/v1/business/voice/voice-ledger';
import { VoiceTransfer } from '../../../src/v1/business/voice/voice-transfer';
import type { TestApi } from './api';

/**
 * 台本（shared/domain/voice/scenarios.ts）を、本物の台帳（Postgres）の上で動かすための支度。
 *
 * 【設計】台本の日付は 2027 年 1 月に固定してある（曜日・祝日・«来週» を台本どおりに読ませるため）。
 * 時計を止めると «その瞬間» から作る操作の ID が重なるので、進む速さは変えずに、起点だけをずらす。
 */
const RealDate = Date;
let offsetMs = 0;
class ShiftedDate extends RealDate {
  constructor(...args: [] | ConstructorParameters<typeof Date>) {
    if (args.length === 0) super(RealDate.now() + offsetMs);
    else super(...args);
  }
  static now = () => RealDate.now() + offsetMs;
  /** ずらす前に作った日時も Date として扱わせる */
  static [Symbol.hasInstance] = (value: unknown) =>
    Object.prototype.toString.call(value) === '[object Date]';
}
export function shiftClock(toMs: number): void {
  offsetMs = toMs - RealDate.now();
  globalThis.Date = ShiftedDate as DateConstructor;
}
export function restoreClock(): void {
  offsetMs = 0;
  globalThis.Date = RealDate;
}

/** 見本の店の ID（table・chef8 など）↔ DB の ID */
export class Names {
  private readonly toDb = new Map<string, string>();
  private readonly toSample = new Map<string, string>();
  constructor(samples: readonly string[]) {
    for (const sample of samples) this.add(sample, randomUUID());
  }
  add(sample: string, id: string): string {
    this.toDb.set(sample, id);
    this.toSample.set(id, sample);
    return id;
  }
  db(sample: string): string {
    return this.toDb.get(sample) ?? sample;
  }
  sample(id: string): string {
    return this.toSample.get(id) ?? id;
  }
  /** 中に出てくる DB の ID を、全部見本の ID に戻す */
  restore<T>(value: T): T {
    const text = JSON.stringify(value).replace(
      /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g,
      (id) => this.sample(id),
    );
    return JSON.parse(text) as T;
  }
}

const PERMISSIONS: readonly BusinessPermission[] = [
  'voice:read',
  'guest:read',
  'guest:read_contact',
  'guest:read_sensitive',
];

/** 台本の店・予約・使えない卓を DB に作る */
export async function createScenarioStore(api: TestApi, scenario: Scenario) {
  const { db } = api;
  const store: VoiceStore = { ...SAMPLE_STORE, ...scenario.store };
  const { timeZone } = store;
  const organizationId = randomUUID();
  const storeId = randomUUID();
  const names = new Names([
    ...store.seatTypes.map(({ id }) => id),
    ...store.courses.map(({ id }) => id),
    ...SAMPLE_TABLES.map(({ id }) => id),
  ]);
  await db.organizations.create({
    data: { id: organizationId, name: 'テスト', created_by: randomUUID() },
  });
  await db.stores.create({
    data: {
      id: storeId,
      organization_id: organizationId,
      display_name: store.name,
      timezone: timeZone,
      is_demo: true,
      store_sync: { create: {} },
      store_settings: {
        create: {
          web_enabled: true,
          slot_minutes: store.slotMinutes,
          web_max_party: store.maxParty,
          web_max_days_ahead: store.maxDaysAhead,
          web_lead_minutes: scenario.leadMinutes ?? 60,
          web_change_deadline_minutes: 60,
          hold_minutes: scenario.holdMinutes ?? 5,
          day_end_hour: store.dayEndHour,
          cancel_policy_text: store.cancelPolicy,
        },
      },
      voice_settings: {
        create: {
          confirm_mode: store.confirmMode,
          ask: store.ask,
          allow_change: store.allowChange,
          allow_cancel: store.allowCancel,
          facts: store.facts.map(({ keywords, answer }) => ({
            keywords: [...keywords],
            answer,
          })),
          transfer_phone_e164: scenario.canTransfer ? '+819000009999' : null,
        },
      },
    },
  });
  await db.seat_types.createMany({
    data: store.seatTypes.map(({ id, name }, index) => ({
      id: names.db(id),
      store_id: storeId,
      name,
      kind: { room: 'private_room', counter: 'counter' }[id] ?? 'table',
      sort_order: index,
    })),
  });
  await db.tables.createMany({
    data: SAMPLE_TABLES.map((table, index) => ({
      id: names.db(table.id),
      store_id: storeId,
      seat_type_id: names.db(table.seatTypeId),
      name: table.id,
      min_party: table.minParty,
      max_party: table.maxParty,
      priority: table.priority,
      is_shared: table.isShared,
      sort_order: index,
    })),
  });
  await db.service_periods.createMany({
    data: store.periods.map((period, index) => ({
      store_id: storeId,
      name: period.name,
      days_of_week: [...period.daysOfWeek],
      start_minute: period.startMinute,
      end_minute: period.endMinute,
      last_entry_minute: period.lastEntryMinute,
      is_web_open: period.isWebOpen,
      sort_order: index,
    })),
  });
  await db.courses.createMany({
    data: store.courses.map(({ id, name, priceAmount }, index) => ({
      id: names.db(id),
      store_id: storeId,
      name,
      price_amount: priceAmount,
      sort_order: index,
    })),
  });

  const at = (date: string, minute: number) =>
    toInstant(date, minute, timeZone);
  const writer = api.get(LedgerWriter);
  const add = async (
    id: string,
    booking: NonNullable<Scenario['bookings']>[number],
    channel: 'staff' | 'web',
  ) => {
    const { serviceDate, minute, partySize } = booking;
    const result = await writer.write({
      storeId,
      mutationId: randomUUID(),
      serviceDate,
      channel,
      actor:
        channel === 'staff'
          ? { kind: 'user', userId: randomUUID(), email: null }
          : { kind: 'guest', userId: null },
      command: {
        type: 'reservation.create',
        id,
        code: booking.code ?? `A${names.sample(id)}`.slice(0, 8).toUpperCase(),
        source: channel === 'staff' ? 'phone' : 'store_page',
        startMs: at(serviceDate, minute).getTime(),
        partySize,
        childCount: booking.childCount ?? 0,
        seatTypeId: booking.seatTypeId ? names.db(booking.seatTypeId) : null,
        details: {
          guestName: booking.guestName ?? 'サトウ',
          guestPhoneE164: booking.guestPhoneE164 ?? CALLER,
          allergies: [...(booking.allergies ?? [])],
        },
      },
    });
    return result.reason?.code ?? null;
  };
  for (const booking of scenario.bookings ?? []) {
    const refused = await add(
      names.add(booking.id, randomUUID()),
      booking,
      'staff',
    );
    if (refused) throw new Error(`初めの予約を作れない: ${refused}`);
  }
  await db.table_blocks.createMany({
    data: (scenario.blocks ?? []).flatMap((block) =>
      SAMPLE_TABLES.filter(
        ({ id, seatTypeId }) =>
          (!block.seatTypeId || seatTypeId === block.seatTypeId) &&
          !block.exceptTableIds?.includes(id),
      ).map(({ id }) => ({
        store_id: storeId,
        table_id: names.db(id),
        start_at: at(block.serviceDate, block.fromMinute),
        end_at: at(block.serviceDate, block.toMinute),
      })),
    ),
  });

  let others = 0;
  return {
    storeId,
    store,
    names,
    context: {
      organizationId,
      storeId,
      restaurantId: null,
      timezone: timeZone,
      isDemo: true,
      isVerified: true,
      status: 'active',
      features: new Set(['voice_trial']),
      permissions: new Set(PERMISSIONS),
    } as unknown as StoreContext,
    /** 話している間に、ほかの客が同じ枠を取ろうとする。取れたら true */
    bookByOther: async (slot: {
      serviceDate: string;
      minute: number;
      partySize: number;
    }) => {
      const id = names.add(`other-${++others}`, randomUUID());
      // 客の予約の画面と同じく、期限の切れた仮押さえを先に片付ける
      await api.get(LedgerClock).releaseHolds(storeId, slot.serviceDate);
      const refused = await add(
        id,
        {
          ...slot,
          id,
          guestName: 'タニン',
          guestPhoneE164: '+819000007777',
        },
        'web',
      );
      return refused === null;
    },
  };
}
/**
 * 5 分で切れる仮押さえを、本物の台帳で再現する。本物は 10 分もち、1 通話も 10 分までなので、
 * 待つだけでは «通話の途中で切れた» を作れない
 */
export async function expireHold(api: TestApi, callId: string): Promise<void> {
  await api.db.$executeRaw`
    UPDATE booking.reservations r SET hold_expires_at = now() - interval '1 second'
    FROM voice.calls c
    WHERE c.id = ${callId}::uuid AND r.status = 'hold'
      AND r.id::text = c.session -> 'hold' ->> 'id'`;
  await api.db.$executeRaw`
    UPDATE voice.calls
    SET session = jsonb_set(session, '{hold,expiresMs}', to_jsonb(${Date.now() - 1000}::bigint))
    WHERE id = ${callId}::uuid AND session -> 'hold' ->> 'id' IS NOT NULL`;
}
export type ScenarioStore = Awaited<ReturnType<typeof createScenarioStore>>;

/**
 * 通話が開く台帳に、書き込みの控えと、台本の «通信の失敗» を差し込む。
 * 失敗は台帳の外側（返事が届く・届かない）で起こすので、中の処理は本物のまま
 */
export function tapLedgers(api: TestApi) {
  const ledgers = api.get(VoiceLedgers);
  const open = ledgers.open.bind(ledgers);
  let writes: Write[] = [];
  let faults: string[] = [];
  let isDown = false;
  const guard = <A extends unknown[], R>(
    call: (...args: A) => Promise<R>,
    isWrite: boolean,
  ) => {
    return async (...args: A): Promise<R> => {
      if (isDown) throw new Error('LEDGER_UNREACHABLE');
      const fault = isWrite ? faults.shift() : undefined;
      if (fault === 'request_lost') throw new Error('TIMEOUT');
      const answer = await call(...args);
      if (fault === 'answer_lost') throw new Error('TIMEOUT');
      return answer;
    };
  };
  const WRITES = ['confirmBooking', 'changeBooking', 'cancelBooking'];
  const spy = jest.spyOn(ledgers, 'open').mockImplementation((...args) => {
    const real = open(...args);
    const wrapped = Object.fromEntries(
      Object.entries(real)
        .filter(([, value]) => typeof value === 'function')
        .map(([name, call]) => [
          name,
          guard(call as () => Promise<unknown>, WRITES.includes(name)),
        ]),
    ) as unknown as VoiceLedger;
    const tapped = spyOn(wrapped);
    // 1 往復ごとに台帳を開き直すので、控えは外に集める
    const push = tapped.writes.push.bind(tapped.writes);
    tapped.writes.push = (...items) => {
      writes.push(...items);
      return push(...items);
    };
    return Object.assign(tapped.ledger, {
      steps: real.steps,
    }) as unknown as ReturnType<typeof open>;
  });
  return {
    begin: (scenario: Pick<Scenario, 'faults'>) => {
      writes = [];
      faults = [...(scenario.faults ?? [])];
      isDown = false;
    },
    setDown: () => {
      isDown = true;
    },
    get writes() {
      return writes;
    },
    restore: () => spy.mockRestore(),
  };
}

/** 台帳・受付箱・キャンセル待ちの最後の状態を、台本と同じ形で読む */
export async function readLedger(
  api: TestApi,
  { storeId, names, store }: ScenarioStore,
  callId: string,
): Promise<LedgerView> {
  const { db } = api;
  const [reservations, inbox, waitlist, steps] = await Promise.all([
    db.reservations.findMany({
      where: { store_id: storeId, status: { not: 'hold' } },
      include: {
        reservation_courses: true,
        reservation_tables: true,
      },
      orderBy: { start_at: 'asc' },
    }),
    db.inbox_items.findMany({ where: { store_id: storeId } }),
    db.waitlist.findMany({ where: { store_id: storeId } }),
    db.tool_calls.findMany({
      where: { call_id: callId, name: 'takeMessage', is_ok: true },
      orderBy: { seq: 'asc' },
    }),
  ]);
  const rows = reservations.map((row): MockReservation => {
    const at = toServiceTime(row.start_at, store.timeZone, store.dayEndHour);
    return names.restore({
      id: row.id,
      code: row.code,
      lockNo: row.lock_no,
      serviceDate: at.serviceDate,
      minute: at.minute,
      partySize: row.party_size,
      childCount: row.child_count,
      seatTypeId: row.seat_type_id,
      courseId: row.reservation_courses[0]?.course_id ?? null,
      guestName: row.guest_name,
      guestPhoneE164: row.guest_phone_e164 ?? '',
      allergies: row.allergies,
      request: row.guest_request,
      status: (['cancelled', 'released', 'expired'].includes(row.status)
        ? 'cancelled'
        : row.status) as MockReservation['status'],
      idempotencyKey: row.idempotency_key,
      tableIds: row.reservation_tables.map(({ table_id }) => table_id),
    });
  });
  const messages = steps.map(
    ({ args }) =>
      ({ callId, idempotencyKey: '', ...(args as object) }) as VoiceMessage,
  );
  const voiceItems = inbox.filter(({ kind }) => kind === 'voice');
  const changeRequests = voiceItems.filter(({ payload }) =>
    /_(?:change|cancel)_request$/.test((payload as { code: string }).code),
  );
  if (voiceItems.length - changeRequests.length !== messages.length) {
    throw new Error(
      `受付箱 ${voiceItems.length} 件と、通話の伝言 ${messages.length} 件が合わない`,
    );
  }
  // 電話での取消は、台帳が受付箱に «取消» として 1 件出す
  const cancelled = inbox
    .filter(({ kind }) => kind === 'cancelled')
    .map(
      ({ reservation_id }): VoiceMessage => ({
        callId,
        idempotencyKey: '',
        kind: 'other',
        body: 'お電話でご予約が取り消されました。',
        isUrgent: false,
        phoneE164: rows.find(({ id }) => id === names.sample(reservation_id!))!
          .guestPhoneE164,
        guestName: null,
        reservationId: reservation_id,
      }),
    );
  return {
    reservations: () => rows,
    inbox: () => [...messages, ...cancelled],
    waitlist: () => waitlist as unknown as ReturnType<LedgerView['waitlist']>,
    changeRequests: () =>
      changeRequests as unknown as ReturnType<LedgerView['changeRequests']>,
  };
}

export const startOfScenario = ({ now, store }: Scenario): number => {
  const { date, minute } = now ?? SCENARIO_NOW;
  const timeZone = store?.timeZone ?? SAMPLE_STORE.timeZone;
  return toInstant(date, minute, timeZone).getTime();
};

/** 店の人が転送に出るか */
export const setStaffAnswers = (api: TestApi, isAnswered: boolean): void => {
  jest
    .spyOn(api.get(VoiceTransfer), 'connect')
    .mockResolvedValue(isAnswered ? 'connected' : 'no_answer');
};

export async function readSession(
  api: TestApi,
  callId: string,
): Promise<VoiceSession> {
  const { session } = await api.db.calls.findUniqueOrThrow({
    where: { id: callId },
    select: { session: true },
  });
  return session as unknown as VoiceSession;
}
export type { Played };
