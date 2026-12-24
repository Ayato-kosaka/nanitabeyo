import { Injectable } from '@nestjs/common';
import type {
  VoiceSettings,
  VoiceSettingsInput,
} from '@shared/contracts/voice';
import type { CalendarOverride } from '@shared/domain/availability';
import type { LedgerState } from '@shared/domain/ledger/types';
import { toServiceTime } from '@shared/domain/serviceDate';
import type { VoiceStore } from '@shared/domain/voice';
import type { voice_settings } from '../../../../../shared/prisma/client';
import { BusinessTransaction, type StoreContext } from '../../../core/business';
import { receptionOf } from '../../guest-booking/guest-availability';
import { GuestAvailability } from '../../guest-booking/guest-availability';
import { type GuestStore, GuestStores } from '../../guest-booking/guest-stores';
import { factsOfPage, type PageFact } from './voice-facts';

/** 通話 1 本に要る店のこと */
export type VoiceProfile = {
  guestStore: GuestStore;
  /** きょうの台帳。営業時間・席の種類・コースを読む */
  today: LedgerState;
  settings: VoiceSettingsInput;
  pageFacts: readonly PageFact[];
  reception: VoiceSettings['reception'];
  store: VoiceStore;
};

/** 読み上げると長すぎて、客が用件を忘れる */
const MAX_POLICY_LENGTH = 120;
const LONG_POLICY = '日にちによって、取消料をいただく場合がございます。';

/**
 * #2194 電話の AI が会話に使う店の設定を、通話のたびに組み立てる。
 *
 * 【設計】営業時間・席・コース・取消の決まりは予約の設定から、駐車場や支払い方法は店のページから読む。
 * 電話用に写しを持つと、店がページを直した日から電話だけが古いことを答える。
 */
@Injectable()
export class VoiceStoreService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly guestStores: GuestStores,
    private readonly availability: GuestAvailability,
  ) {}

  async read({
    storeId,
    isDemo,
  }: Pick<StoreContext, 'storeId' | 'isDemo'>): Promise<VoiceProfile> {
    const { db } = this.transaction;
    const nowMs = Date.now();
    const [guestStore, row, texts, page] = await Promise.all([
      this.guestStores.ofReservation(db, storeId),
      db.voice_settings.findUnique({ where: { store_id: storeId } }),
      db.store_settings.findUniqueOrThrow({
        where: { store_id: storeId },
        select: { cancel_policy_text: true, day_end_hour: true },
      }),
      db.restaurant_profiles.findFirst({ where: { owner_store_id: storeId } }),
    ]);
    const { serviceDate } = toServiceTime(
      new Date(nowMs),
      guestStore.timeZone,
      texts.day_end_hour,
    );
    const [[today], overrides] = await Promise.all([
      this.availability.readDays(storeId, [serviceDate]),
      db.calendar_overrides.findMany({
        where: {
          store_id: storeId,
          service_date: { gte: new Date(serviceDate) },
        },
        orderBy: { service_date: 'asc' },
        take: 400,
      }),
    ]);
    const settings = settingsOf(row, isDemo);
    const pageFacts = factsOfPage(page);
    const policy = texts.cancel_policy_text?.replace(/\s+/g, ' ').trim();
    const store: VoiceStore = {
      id: storeId,
      name: settings.greetingName ?? guestStore.name,
      nameReading: settings.greetingName ? null : (page?.name_kana ?? null),
      greetingExtra: settings.greetingExtra,
      timeZone: guestStore.timeZone,
      dayEndHour: today.settings.dayEndHour,
      slotMinutes: today.settings.slotMinutes,
      periods: today.periods,
      overrides: groupByDate(overrides),
      holidayRule: today.settings.holidayRule,
      maxParty: Math.min(
        settings.maxParty ?? today.settings.webMaxParty,
        today.settings.webMaxParty,
      ),
      maxDaysAhead: today.settings.webMaxDaysAhead,
      confirmMode: settings.confirmMode,
      seatTypes: withSpokenNames(
        today.seatTypes
          .filter(({ isWebVisible }) => isWebVisible)
          .map(({ id, name }) => ({ id, name })),
        /(?:の)?(?:お)?席$/,
      ),
      courses: withSpokenNames(
        Object.values(today.courses)
          .filter(({ isActive, isWebVisible }) => isActive && isWebVisible)
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map(({ id, name, priceAmount }) => ({
            id,
            name,
            itemCount: Number(/(\d+)\s*品/.exec(name)?.[1]) || null,
            priceAmount,
          })),
        /(?:の)?コース$/,
      ),
      ask: settings.ask,
      // 店が電話のために書いた答えが先。ページの内容と違っていても、書いた人の意図を優先する
      facts: [
        ...settings.facts.map((fact) => ({ ...fact, topic: fact.keywords[0] })),
        ...pageFacts.map(({ label, keywords, answer }) => ({
          topic: label,
          keywords,
          answer,
        })),
      ],
      allowChange: settings.allowChange,
      allowCancel: settings.allowCancel,
      cancelPolicy: !policy
        ? null
        : policy.length <= MAX_POLICY_LENGTH
          ? policy
          : LONG_POLICY,
      isRecording: false,
    };
    return {
      guestStore,
      today,
      settings,
      pageFacts,
      reception: receptionOf(guestStore, today.settings, nowMs).state,
      store,
    };
  }

  /** 店の人の電話につなぐ時間の中か */
  isTransferOpen({ settings, store }: VoiceProfile, nowMs: number): boolean {
    if (!settings.transferPhoneE164) return false;
    if (settings.transferHours.length === 0) return true;
    const { serviceDate, minute } = toServiceTime(
      new Date(nowMs),
      store.timeZone,
      store.dayEndHour,
    );
    const weekday = new Date(`${serviceDate}T00:00:00Z`).getUTCDay();
    return settings.transferHours.some(
      (hours) =>
        hours.daysOfWeek.includes(weekday) &&
        hours.startMinute <= minute &&
        minute < hours.endMinute,
    );
  }
}

/**
 * 客が縮めて言う名前を足す。«テーブル席» は «テーブルで»、«おまかせ 8 品コース» は «おまかせコースで»。
 * 短すぎる言い方は、ほかの言葉に当たるので足さない。2 つ以上に当てはまる言い方も足さない
 * （«おまかせで» が 5 品と 8 品のどちらか分からないときは、黙って選ばずに聞く）
 */
export function withSpokenNames<T extends { name: string }>(
  rows: readonly T[],
  tail: RegExp,
): (T & { aliases: string[] })[] {
  const shorter = ({ name }: T): string[] => {
    const uncounted = name.replace(/\s*[0-9０-９]+\s*品\s*(?:の)?/, '').trim();
    const ways = [
      name.replace(tail, ''),
      uncounted,
      uncounted.replace(tail, ''),
    ];
    return [...new Set(ways.map((way) => way.trim()))].filter(
      (way) => way !== name && way.length >= 2 && way !== 'コース',
    );
  };
  const all = rows.flatMap((row) => [row.name, ...shorter(row)]);
  const isShared = (way: string) => all.filter((x) => x === way).length > 1;
  return rows.map((row) => ({
    ...row,
    aliases: shorter(row).filter((way) => !isShared(way)),
  }));
}

function groupByDate(
  rows: readonly {
    service_date: Date;
    kind: string;
    start_minute: number | null;
    end_minute: number | null;
    seat_type_id: string | null;
  }[],
): VoiceStore['overrides'] {
  const byDate: Record<string, CalendarOverride[]> = {};
  for (const row of rows) {
    const date = row.service_date.toISOString().slice(0, 10);
    (byDate[date] ??= []).push({
      kind: row.kind as CalendarOverride['kind'],
      startMinute: row.start_minute,
      endMinute: row.end_minute,
      seatTypeId: row.seat_type_id,
    });
  }
  return byDate;
}

const DEFAULT_ASK: VoiceSettingsInput['ask'] = {
  children: 'ask',
  seat: 'skip',
  course: 'skip',
  allergies: 'ask',
};

/** 台帳に書くのは練習用の店だけ。ほかの店では、空きを本物から読んで «書かないお試し» にする */
export const confirmModeOf = (
  { isDemo }: Pick<StoreContext, 'isDemo'>,
  settings: VoiceSettingsInput,
) => (isDemo ? settings.confirmMode : 'test');

/**
 * まだ保存していない店の設定。練習用の店は、試した予約が台帳に入るところまで見られるように «そのまま確定» にする。
 * ほかの店は «お試し» から始める（店が選ぶまで、電話の予約が勝手に入り始めない）
 */
export function settingsOf(
  row: voice_settings | null,
  isDemo: boolean,
): VoiceSettingsInput {
  return {
    lockNo: row?.lock_no ?? 0,
    isAnswering: row?.is_enabled ?? false,
    confirmMode: (row?.confirm_mode ??
      (isDemo ? 'auto' : 'test')) as VoiceSettingsInput['confirmMode'],
    greetingName: row?.greeting_name ?? null,
    greetingExtra: row?.greeting_extra ?? null,
    maxParty: row?.max_party ?? null,
    ask: { ...DEFAULT_ASK, ...(row?.ask as object | undefined) },
    allowChange: row?.allow_change ?? true,
    allowCancel: row?.allow_cancel ?? true,
    transferPhoneE164: row?.transfer_phone_e164 ?? null,
    transferHours: (row?.transfer_hours ??
      []) as VoiceSettingsInput['transferHours'],
    facts: (row?.facts ?? []) as VoiceSettingsInput['facts'],
    transcriptDays: row?.transcript_days ?? 90,
    voiceName: row?.voice_name ?? null,
    speakingRate: (row?.speaking_rate ??
      'normal') as VoiceSettingsInput['speakingRate'],
  };
}
