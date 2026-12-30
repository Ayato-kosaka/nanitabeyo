import { Injectable } from '@nestjs/common';
import type {
  GuestAlternatives,
  GuestBookingInput,
  GuestBookingPage,
  GuestBookingSummary,
  GuestCalendar,
  GuestQuestion,
  GuestSlots,
  GuestSlotTime,
  GuestSlotsInput,
} from '@shared/contracts/guestBooking';
import { guestReasonOf } from '@shared/contracts/errors';
import type { Slot } from '@shared/domain/availability';
import type { CourseOrder } from '@shared/domain/ledger/commands';
import { withoutExpiredHolds } from '@shared/domain/ledger/clock';
import { judgePlacement, slotsOf } from '@shared/domain/ledger/select';
import type { LedgerSettings, LedgerState } from '@shared/domain/ledger/types';
import { nearestOpenSlots } from '@shared/domain/guestBooking';
import { addDays, toInstant, toServiceTime } from '@shared/domain/serviceDate';
import { storeImageOf } from '@shared/domain/storeImage';
import { BusinessTransaction } from '../../core/business';
import { env } from '../../core/config/env';
import { LedgerRepository } from '../../core/ledger';
import { type GuestStore, GuestStores } from './guest-stores';
import { translate } from './translate';

const MINUTE = 60_000;
/** 店のページで «いちばん早く空いている日» を探す範囲 */
const LOOK_AHEAD_DAYS = 14;
/** 満席のときに案内する、前後の日 */
const NEAR_DAYS = { before: 3, after: 7 };
/** «同じくらいの時刻» とみなすずれ */
const SAME_TIME_MINUTES = 90;

export type GuestParty = {
  partySize: number;
  childCount?: number;
  seatTypeId?: string | null;
  courses?: readonly CourseOrder[];
};
/** 誰が聞いているか。店の人には、ネットに出していない席と、ネットの受付の外の日も答える */
export type AskOptions = {
  exceptReservationId?: string;
  channel?: 'web' | 'staff';
  /** 滞在の長さを決めてあるとき（店の人だけ） */
  durationMinutes?: number;
  /** 席割りの確定後に、席の移動を確認すれば受けられる時刻も答える（店の人だけ。#2302） */
  proposesMoves?: boolean;
};
type Reception = {
  state: 'open' | 'paused' | 'off';
  pausedUntilMs: number | null;
  firstDate: string;
  lastDate: string;
};

/** 店が、いまネットの予約を受けているか */
export function receptionOf(
  store: Pick<GuestStore, 'pause' | 'timeZone'>,
  settings: LedgerSettings,
  nowMs: number,
): Reception {
  const dateAt = (ms: number) =>
    toServiceTime(new Date(ms), store.timeZone, settings.dayEndHour)
      .serviceDate;
  const dates = {
    firstDate: dateAt(nowMs + settings.webLeadMinutes * MINUTE),
    lastDate: addDays(dateAt(nowMs), settings.webMaxDaysAhead),
  };
  const untilMs = settings.webPausedUntilMs;
  if (!settings.webEnabled)
    return { state: 'off', pausedUntilMs: null, ...dates };
  if (store.pause) {
    return { state: 'paused', pausedUntilMs: store.pause.untilMs, ...dates };
  }
  return untilMs !== null && nowMs < untilMs
    ? { state: 'paused', pausedUntilMs: untilMs, ...dates }
    : { state: 'open', pausedUntilMs: null, ...dates };
}

/** 客に見せる時刻。空いている卓の数そのものは、店の中の事情なので出さない */
const toTime = (slot: Slot): GuestSlotTime => ({
  startMs: slot.startMs,
  minute: slot.minute,
  isFew: slot.remainingTables <= 1,
});
const LAST_DATE = '9999-12-31';
const todayOf = ({ timeZone, settings }: LedgerState, nowMs: number) =>
  toServiceTime(new Date(nowMs), timeZone, settings.dayEndHour).serviceDate;
const datesBetween = (from: string, to: string): string[] => {
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);
  return dates;
};

/** いま売っていないコース・席を選んでいる（古い画面・知っている ID で聞いてきた） */
function unsoldReason(
  state: LedgerState,
  { courses = [], seatTypeId }: GuestParty,
  channel: 'web' | 'staff',
): 'course_unavailable' | 'no_table_for_party' | null {
  const isSold = (row?: { isWebVisible: boolean }) =>
    !!row && (channel === 'staff' || row.isWebVisible);
  const isCourseSold = ({ courseId }: CourseOrder) =>
    state.courses[courseId]?.isActive && isSold(state.courses[courseId]);
  if (!courses.every(isCourseSold)) return 'course_unavailable';
  const seatType = state.seatTypes.find((type) => type.id === seatTypeId);
  return seatTypeId && !isSold(seatType) ? 'no_table_for_party' : null;
}

/**
 * #2194 客に見せる «店が受けているか・何時なら入るか»。
 *
 * 【設計】空きの判定は shared/domain/ledger が正。ここは日をまとめて読み、答えを客に見せてよい形に直すだけ。
 * 期限の過ぎた仮押さえは、片付ける前でも空いているものとして見せる。
 */
@Injectable()
export class GuestAvailability {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
    private readonly stores: GuestStores,
  ) {}

  async summary(
    key: string,
    input: GuestBookingInput,
  ): Promise<GuestBookingSummary> {
    const store = await this.stores.find(key);
    if (!store) return { state: 'off' };
    const settings = await this.settingsOf(store);
    const nowMs = Date.now();
    const { state, ...reception } = receptionOf(store, settings, nowMs);
    if (state === 'off') return { state };
    const canSearch = state === 'open' && input.partySize !== undefined;
    return {
      state,
      storeId: store.storeId,
      key: store.key,
      timeZone: store.timeZone,
      confirmMode: settings.webConfirmMode,
      minParty: settings.webMinParty,
      maxParty: settings.webMaxParty,
      ...reception,
      next: canSearch
        ? await this.nextOpening(store, input.partySize!, input.date, reception)
        : null,
    };
  }

  private async nextOpening(
    store: GuestStore,
    partySize: number,
    date: string | undefined,
    { firstDate, lastDate }: Pick<Reception, 'firstDate' | 'lastDate'>,
  ) {
    const limit = addDays(firstDate, LOOK_AHEAD_DAYS - 1);
    const dates = date
      ? [date]
      : datesBetween(firstDate, limit < lastDate ? limit : lastDate);
    for (const state of await this.readDays(store.storeId, dates)) {
      const { slots } = await this.judgeDay(state, { partySize });
      const open = slots.filter((slot) => slot.isAvailable);
      if (open.length > 0) {
        return { date: state.serviceDate, partySize, slots: open.map(toTime) };
      }
    }
    return dates.length > 0 ? { date: dates[0], partySize, slots: [] } : null;
  }

  async page(key: string, language: string): Promise<GuestBookingPage> {
    const store = await this.stores.get(key);
    const { db } = this.transaction;
    const where = { store_id: store.storeId, is_active: true };
    const [settings, texts, courses, seatTypes, questions] = await Promise.all([
      this.settingsOf(store),
      db.store_settings.findUniqueOrThrow({
        where: { store_id: store.storeId },
        select: {
          cancel_policy_text: true,
          guest_note_prompt: true,
        },
      }),
      db.courses.findMany({
        where: { ...where, is_web_visible: true },
        orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
      }),
      db.seat_types.findMany({
        // ネットで売る卓が 1 つも無い種類は、選んでも必ず «満席» になる
        where: {
          store_id: store.storeId,
          is_web_visible: true,
          tables: { some: { is_active: true, is_web_sellable: true } },
        },
        orderBy: [{ sort_order: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true },
      }),
      this.questions(store.storeId, language),
    ]);
    const { state, ...reception } = receptionOf(store, settings, Date.now());
    return {
      storeId: store.storeId,
      key: store.key,
      restaurantId: store.restaurantId,
      storeName: store.name,
      storePhone: store.phone,
      timeZone: store.timeZone,
      isPractice: store.isDemo,
      state,
      ...reception,
      confirmMode: settings.webConfirmMode,
      minParty: settings.webMinParty,
      maxParty: settings.webMaxParty,
      isWaitlistOpen: state !== 'off' && settings.waitlistEnabled,
      courses: courses.map((course) => {
        const text = translate(course.translations, language);
        return {
          id: course.id,
          name: text.name ?? course.name,
          description: text.description ?? course.description,
          priceAmount:
            course.price_amount === null ? null : Number(course.price_amount),
          priceCurrency: course.price_currency,
          priceUnit: course.price_unit as 'person' | 'group',
          durationMinutes: course.duration_minutes,
          minParty: course.min_party,
          maxParty: course.max_party,
          imageUrls: course.image_paths.flatMap(
            (path) =>
              storeImageOf(path, `https://${env.CDN_PUBLIC_HOST}`)?.mediumUrl ??
              [],
          ),
        };
      }),
      seatTypes,
      questions,
      notePrompt: texts.guest_note_prompt,
      cancelPolicyText: texts.cancel_policy_text,
      changeDeadlineMinutes: settings.webChangeDeadlineMinutes,
    };
  }

  /** 店が決めた、予約のときの質問 */
  async questions(storeId: string, language: string): Promise<GuestQuestion[]> {
    const rows = await this.transaction.db.guest_questions.findMany({
      where: { store_id: storeId, is_active: true },
      orderBy: [{ sort_order: 'asc' }, { created_at: 'asc' }],
    });
    return rows.map((row) => {
      const text = translate(row.translations, language);
      const options = row.options as { value: string; label: string }[];
      return {
        id: row.id,
        label: text.label ?? row.label,
        kind: row.kind as GuestQuestion['kind'],
        options: options.map(({ value, label }) => ({
          value,
          label: text.options?.[value] ?? label,
        })),
        isRequired: row.is_required,
      };
    });
  }

  async calendar(
    store: GuestStore,
    input: { from: string; to: string } & GuestParty,
  ): Promise<GuestCalendar> {
    const settings = await this.settingsOf(store);
    const reception = receptionOf(store, settings, Date.now());
    const dates = datesBetween(input.from, input.to);
    const isBookable = (date: string) =>
      reception.firstDate <= date && date <= reception.lastDate;
    const states = new Map(
      reception.state === 'open'
        ? (await this.readDays(store.storeId, dates.filter(isBookable))).map(
            (state) => [state.serviceDate, state],
          )
        : [],
    );
    const days: GuestCalendar['days'][number][] = [];
    for (const date of dates) {
      const state = states.get(date);
      if (!state) {
        const isOut = reception.state === 'open';
        days.push({ date, state: isOut ? 'not_open' : 'closed' });
        continue;
      }
      const { slots, dayReason } = await this.judgeDay(state, input);
      const open = slots.filter((slot) => slot.isAvailable);
      if (dayReason) days.push({ date, state: 'closed' });
      else if (open.length === 0) {
        const isOver = slots.every((slot) => slot.reason === 'too_late');
        days.push({ date, state: isOver ? 'not_open' : 'full' });
      } else {
        const isFew = open.every((slot) => slot.remainingTables <= 1);
        days.push({ date, state: isFew ? 'few' : 'available' });
      }
    }
    return { days };
  }

  async slots(
    store: GuestStore,
    input: Pick<GuestSlotsInput, 'date' | 'minute'> & GuestParty,
    options: AskOptions = {},
  ): Promise<GuestSlots> {
    const { date } = input;
    const settings = await this.settingsOf(store);
    const reception = receptionOf(store, settings, Date.now());
    if (reception.state !== 'open') {
      return { date, slots: [], dayReason: 'web_closed', alternatives: null };
    }
    const [state] = await this.readDays(
      store.storeId,
      [date],
      [options.exceptReservationId ?? ''].filter(Boolean),
    );
    const result = await this.judgeDay(state, input, options);
    const isWanted = (slot: Slot) =>
      slot.minute === input.minute && slot.isAvailable;
    const needsOther =
      input.minute !== undefined && !result.slots.some(isWanted);
    return {
      date,
      slots: result.slots.map((slot) => ({
        ...toTime(slot),
        isFew: slot.isAvailable && slot.remainingTables <= 1,
        endMs: slot.endMs,
        isAvailable: slot.isAvailable,
        reason: slot.reason && guestReasonOf(slot.reason),
        shortStay: slot.shortStay && {
          durationMinutes: slot.shortStay.durationMinutes,
          endMs: slot.shortStay.endMs,
        },
      })),
      dayReason: result.dayReason && guestReasonOf(result.dayReason),
      alternatives: needsOther
        ? await this.alternatives(
            store,
            { state, slots: result.slots },
            input.minute!,
            input,
            options,
          )
        : null,
    };
  }

  /**
   * 希望の時刻に入らないときの案。近い時刻・近い日・ほかの席の種類・同じ事業者のほかの店。
   * slots は、呼び出し側が同じ条件で調べ終えたその日の一覧（同じ計算を 2 回しない）
   */
  async alternatives(
    store: GuestStore,
    { state, slots }: { state: LedgerState; slots: readonly Slot[] },
    minute: number,
    party: GuestParty,
    options: AskOptions = {},
  ): Promise<GuestAlternatives> {
    const { serviceDate: date, settings } = state;
    const nowMs = Date.now();
    const { channel = 'web' } = options;
    const { firstDate, lastDate } =
      channel === 'web'
        ? receptionOf(store, settings, nowMs)
        : { firstDate: todayOf(state, nowMs), lastDate: LAST_DATE };
    const nearby = datesBetween(
      addDays(date, -NEAR_DAYS.before),
      addDays(date, NEAR_DAYS.after),
    ).filter((day) => day !== date && firstDate <= day && day <= lastDate);

    const days: GuestAlternatives['days'][number][] = [];
    // 抜けの無い並びで読むので、希望の日を挟んで前と後ろに分ける
    for (const side of [
      nearby.filter((day) => day < date),
      nearby.filter((day) => day > date),
    ]) {
      for (const other of await this.readDays(store.storeId, side)) {
        const found = await this.nearTime(other, minute, party, options);
        if (found) days.push({ date: other.serviceDate, ...found });
      }
    }
    const distance = (day: string) =>
      Math.abs(Date.parse(day) - Date.parse(date));
    const nearDays = days
      .sort((a, b) => distance(a.date) - distance(b.date))
      .slice(0, 3)
      .sort((a, b) => (a.date < b.date ? -1 : 1));

    const startMs = toInstant(date, minute, state.timeZone).getTime();
    const seatTypes = party.seatTypeId
      ? state.seatTypes.filter(
          (type) =>
            type.isWebVisible &&
            type.id !== party.seatTypeId &&
            judgePlacement(state, startMs, {
              ...party,
              nowMs,
              channel,
              seatTypeId: type.id,
              exceptId: options.exceptReservationId,
            }).isAvailable,
        )
      : [];
    return {
      times: nearestOpenSlots(slots, minute, 3).map(toTime),
      days: nearDays,
      seatTypes: seatTypes.map(({ id, name }) => ({ id, name })),
      stores: await this.sisterStores(store, date, minute, party),
      canWait:
        channel === 'web'
          ? this.canWait(state, party)
          : state.day?.state !== 'closed',
    };
  }

  /** この日のキャンセル待ちを受けているか */
  private canWait(state: LedgerState, party: GuestParty): boolean {
    const { settings } = state;
    if (state.day?.state === 'closed') return false;
    if (
      party.partySize < settings.webMinParty ||
      settings.webMaxParty < party.partySize
    ) {
      return false;
    }
    return settings.waitlistEnabled;
  }

  private async sisterStores(
    store: GuestStore,
    date: string,
    minute: number,
    party: GuestParty,
  ): Promise<GuestAlternatives['stores']> {
    const found: GuestAlternatives['stores'][number][] = [];
    // 練習用の店から本物の店へ、客を案内しない
    if (store.isDemo) return found;
    for (const sister of await this.stores.sisters(store.storeId)) {
      const settings = await this.settingsOf(sister);
      if (receptionOf(sister, settings, Date.now()).state !== 'open') continue;
      const [state] = await this.readDays(sister.storeId, [date]);
      // コースと席の種類は店ごとに違うので、人数だけで見る
      const { partySize, childCount } = party;
      const time = await this.nearTime(state, minute, {
        partySize,
        childCount,
      });
      if (time) found.push({ key: sister.key, name: sister.name, ...time });
      if (found.length === 3) break;
    }
    return found;
  }

  private async nearTime(
    state: LedgerState,
    minute: number,
    party: GuestParty,
    options: AskOptions = {},
  ): Promise<{ startMs: number; minute: number } | null> {
    const { slots } = await this.judgeDay(state, party, options);
    const [slot] = nearestOpenSlots(slots, minute, 1);
    return slot && Math.abs(slot.minute - minute) <= SAME_TIME_MINUTES
      ? { startMs: slot.startMs, minute: slot.minute }
      : null;
  }

  // ---- 台帳を読む ----

  async settingsOf({
    storeId,
  }: Pick<GuestStore, 'storeId'>): Promise<LedgerSettings> {
    return (await this.ledger.readHead(this.transaction.db, storeId)).settings;
  }

  /** @param dates 早い順で、抜けの無い日付 */
  async readDays(
    storeId: string,
    dates: readonly string[],
    reservationIds: readonly string[] = [],
  ): Promise<LedgerState[]> {
    if (dates.length === 0) return [];
    const { db } = this.transaction;
    const states = await this.ledger.loadDays(
      db,
      storeId,
      dates,
      0,
      reservationIds,
    );
    const nowMs = Date.now();
    return states.map((state) => withoutExpiredHolds(state, nowMs));
  }

  async judgeDay(
    state: LedgerState,
    party: GuestParty,
    options: AskOptions = {},
  ) {
    const nowMs = Date.now();
    const { channel = 'web' } = options;
    // もう受けた予約の変更では、あとから下げたコースと席もそのまま使える
    const unsold = options.exceptReservationId
      ? null
      : unsoldReason(state, party, channel);
    if (unsold) return { slots: [], dayReason: unsold };
    return slotsOf(state, {
      nowMs,
      channel,
      durationMinutes: options.durationMinutes,
      partySize: party.partySize,
      seatTypeId: party.seatTypeId,
      courses: party.courses,
      exceptId: options.exceptReservationId,
      proposesMoves: options.proposesMoves,
      isStoreOffline: await this.ledger.isStoreOffline(
        this.transaction.db,
        state,
        nowMs,
      ),
    });
  }
}
