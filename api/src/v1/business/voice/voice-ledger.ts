import { Injectable } from '@nestjs/common';
import type {
  LedgerCommand,
  ReservationChanges,
} from '@shared/domain/ledger/commands';
import type { LedgerReasonCode } from '@shared/domain/ledger/reasons';
import { isFromMedia, judgePlacement } from '@shared/domain/ledger/select';
import type { LedgerState } from '@shared/domain/ledger/types';
import { addDays, toInstant, toServiceTime } from '@shared/domain/serviceDate';
import {
  type BookingSnapshot,
  type LedgerBooking,
  pickAlternatives,
  type SlotOffer,
  type SlotRefusal,
  type VoiceLedger,
  type VoiceMessage,
  type VoiceSlot,
  type WriteAnswer,
  type WriteRefusal,
} from '@shared/domain/voice';
import type { Prisma } from '../../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../../core/business';
import { uuidFrom } from '../../../core/business/content-hash';
import {
  hashSecret,
  humanCodeFrom,
  normalizeHumanCode,
} from '../../../core/business/secrets';
import {
  LedgerClock,
  LedgerRepository,
  LedgerWriter,
  type LedgerWriteResult,
  type LedgerWritten,
} from '../../../core/ledger';
import { DeclinedRequests } from '../../guest-booking/declined-requests';
import { GuestAvailability } from '../../guest-booking/guest-availability';
import { manageTokenOf } from '../../guest-booking/guest-reservation-view';
import { BookingPayments } from '../payments/booking-payments';
import { isVirtual, virtualHoldOf } from './voice-hold';
import type { VoiceProfile } from './voice-store.service';
import { VoiceTransfer } from './voice-transfer';

/** 押さえが無い «変更の枠»・お試しの枠の期限。客の画面の仮押さえと同じ長さ */
const VIRTUAL_HOLD_MS = 10 * 60_000;
/** 代わりの枠を探す日の幅 */
const NEAR_DAYS = 3;
/** 同じ番号で入れておける «これからの予約»。越えたら店に確かめてもらう（席をまとめて押さえる荒らしへの備え） */
const MAX_UPCOMING_PER_PHONE = 5;
const REJECT_REASONS: ReadonlySet<string> = new Set<SlotRefusal['reason']>([
  'web_closed',
  'party_out_of_range',
  'too_far',
  'closed_day',
  'outside_hours',
  'course_unavailable',
  'course_cutoff',
  'course_sold_out',
  'too_late',
  'arrival_limit',
  'concurrent_limit',
  'early_min_party',
  'private_hire',
  'private_hire_conflict',
  'kept_for_store',
  'no_table_for_party',
  'full',
]);

/** 台帳とのやり取り 1 回。通話の記録に残す */
export type LedgerStep = {
  name: keyof VoiceLedger;
  args: Prisma.InputJsonObject;
  result: Prisma.InputJsonObject;
  isOk: boolean;
  /** 断られた理由・例外の種類 */
  code: string | null;
  latencyMs: number;
};
type VoiceCallRef = { storeId: string; callId: string; isDryRun: boolean };

const BOOKING = {
  id: true,
  code: true,
  status: true,
  source: true,
  lock_no: true,
  service_date: true,
  start_at: true,
  party_size: true,
  child_count: true,
  seat_type_id: true,
  guest_name: true,
  guest_phone_e164: true,
  guest_request: true,
  allergies: true,
  hold_expires_at: true,
  payment_status: true,
  reservation_courses: {
    select: { course_id: true, quantity: true },
    orderBy: { id: 'asc' },
  },
} satisfies Prisma.reservationsSelect;
type Row = Prisma.reservationsGetPayload<{ select: typeof BOOKING }>;

/** 復唱のあとに、店が予約を直していた */
class AlreadyChanged extends Error {}

/** #2194 通話 1 本ぶんの台帳を作る */
@Injectable()
export class VoiceLedgers {
  constructor(
    readonly transaction: BusinessTransaction,
    readonly repository: LedgerRepository,
    readonly writer: LedgerWriter,
    readonly clock: LedgerClock,
    readonly availability: GuestAvailability,
    readonly declined: DeclinedRequests,
    readonly payments: BookingPayments,
    readonly transfer: VoiceTransfer,
  ) {}

  open(call: VoiceCallRef, profile: VoiceProfile): StoreVoiceLedger {
    return new StoreVoiceLedger(this, call, profile);
  }
}

/**
 * #2194 電話の AI が頼む 12 の操作を、本物の台帳に当てる。
 *
 * 【設計】
 * - 書き込みは全部 LedgerWriter を通る（店の人・客の画面と同じ判定・同じ履歴）。ここは電話の言葉に直すだけ。
 * - 同じ冪等キーの 2 回目に同じ答えを返すため、操作の ID を冪等キーから決める。返事が途中で消えて送り直しても 1 件のまま。
 * - 台帳が «断った» と答えたときだけ refused を返す。書けたか分からないときは例外のまま上げ、
 *   会話の側が確かめ直す（取れていない予約を «お取りしました» と言わない）。
 * - お試し（isDryRun）では空きだけを本物から読み、予約・受付箱・キャンセル待ちには何も書かない。
 */
export class StoreVoiceLedger implements VoiceLedger {
  /** この往復で台帳とやり取りした順の記録 */
  readonly steps: LedgerStep[] = [];
  /** 書こうとした予約。«書けていたか» を冪等キーから確かめるときに使う */
  private readonly targets = new Map<string, string>();

  constructor(
    private readonly on: VoiceLedgers,
    private readonly call: VoiceCallRef,
    private readonly profile: VoiceProfile,
  ) {}

  private get db() {
    return this.on.transaction.db;
  }

  // ---- 空きと仮押さえ ----

  checkAvailability: VoiceLedger['checkAvailability'] = (input) =>
    this.step('checkAvailability', { slot: input.slot }, async () => {
      const refused = await this.judge(input.slot, input.changingReservationId);
      return refused ?? { status: 'available' };
    });

  /**
   * 1 本の通話が押さえる席は、いつも 1 つ。選び直したら、いまの仮押さえを動かす
   * （新しく作ってから前のを放すと、残り 1 卓の日に自分の席とぶつかる）。
   */
  holdSlot: VoiceLedger['holdSlot'] = ({ slot, changingReservationId }) =>
    this.step('holdSlot', { slot }, async () => {
      const { storeId, callId, isDryRun } = this.call;
      const virtual = {
        status: 'held' as const,
        expiresMs: Date.now() + VIRTUAL_HOLD_MS,
      };
      if (isDryRun || changingReservationId !== null) {
        const refused = await this.judge(slot, changingReservationId);
        if (refused) return refused;
        // 変える予約は、元の席を持ったままにする。新しい枠は、書く瞬間にもう一度確かめる
        await this.releaseOwnHold();
        const target = changingReservationId ?? callId;
        return { ...virtual, holdId: virtualHoldOf(target) };
      }
      if (this.profile.reception !== 'open') {
        return this.refusal(slot, 'web_closed', null);
      }
      await this.on.clock.releaseHolds(storeId, slot.serviceDate);
      const held = await this.ownHold();
      const id = held?.id ?? uuidFrom(callId, 'hold', Date.now());
      const wish = {
        startMs: this.startOf(slot),
        partySize: slot.partySize,
        childCount: slot.childCount,
        seatTypeId: slot.seatTypeId,
        courses: this.coursesOf(slot),
      };
      const result = await this.write(
        slot.serviceDate,
        uuidFrom(callId, 'hold', id, Date.now()),
        held
          ? { type: 'reservation.update', id, changes: wish }
          : {
              type: 'reservation.create',
              id,
              code: humanCodeFrom(id, 6),
              source: 'ai_voice',
              hold: true,
              ...wish,
            },
        held
          ? undefined
          : async (tx) => {
              await tx.reservations.update({
                where: { id },
                data: {
                  idempotency_key: this.holdKey(id),
                  manage_token_hash: hashSecret(manageTokenOf(id)),
                },
                select: { id: true },
              });
            },
      );
      if (result.reason) {
        return this.refusal(slot, rejectReasonOf(result.reason.code), null);
      }
      const row = await this.read(id);
      return {
        status: 'held',
        holdId: id,
        expiresMs: row?.hold_expires_at?.getTime() ?? Date.now(),
      };
    });

  extendHold: VoiceLedger['extendHold'] = (holdId) =>
    this.step('extendHold', {}, async () => {
      if (isVirtual(holdId)) return { expiresMs: Date.now() + VIRTUAL_HOLD_MS };
      const row = await this.liveHold(holdId);
      if (!row) return null;
      const result = await this.write(
        dateOf(row.service_date),
        uuidFrom(holdId, 'extend', Date.now()),
        { type: 'reservation.update', id: holdId, changes: {} },
      );
      if (result.reason) return null;
      const next = await this.liveHold(holdId);
      return next && { expiresMs: next.hold_expires_at!.getTime() };
    });

  releaseHold: VoiceLedger['releaseHold'] = (holdId) =>
    this.step('releaseHold', {}, async () => {
      if (!isVirtual(holdId)) await this.releaseOwnHold();
    });

  // ---- 書き込み ----

  confirmBooking: VoiceLedger['confirmBooking'] = ({
    idempotencyKey,
    holdId,
    booking,
    mode,
  }) =>
    this.step('confirmBooking', { mode }, async () => {
      this.requireReal();
      this.targets.set(idempotencyKey, holdId);
      const known = await this.answerOf(idempotencyKey);
      if (known) return known;
      const held = await this.liveHold(holdId);
      // 復唱した枠と、押さえている枠が違う（別の画面から動かされた）
      if (!held || !isSameSlot(this.bookingOf(held), booking)) {
        return refused('hold_expired');
      }
      const doubt = await this.doubtAbout(booking);
      const isRequest =
        mode === 'request' ||
        doubt !== null ||
        this.profile.today.settings.webConfirmMode === 'request';
      const details = await this.write(
        booking.serviceDate,
        uuidFrom(idempotencyKey, 'details'),
        {
          type: 'reservation.update',
          id: holdId,
          changes: {
            guestName: booking.guestName,
            guestPhoneE164: booking.guestPhoneE164,
            guestLanguage: 'ja',
            guestRequest: booking.request,
            allergies: booking.allergies,
          },
        },
      );
      if (details.reason) return refused('hold_expired');
      const result = await this.write(
        booking.serviceDate,
        commitIdOf(idempotencyKey),
        {
          type: 'reservation.action',
          id: holdId,
          action: isRequest ? 'submit' : 'confirm',
        },
        (tx) => this.on.declined.recover(tx, this.call.callId, holdId),
      );
      if (result.reason) return refused('hold_expired');
      if (doubt) {
        await this.note(idempotencyKey, doubt, {
          reservationId: holdId,
          isUrgent: true,
        });
      }
      return this.written(holdId);
    });

  changeBooking: VoiceLedger['changeBooking'] = ({
    idempotencyKey,
    reservationId,
    lockNo,
    booking,
    mode,
  }) =>
    this.step('changeBooking', { reservationId, mode }, async () => {
      this.requireReal();
      this.targets.set(idempotencyKey, reservationId);
      const known = await this.answerOf(idempotencyKey);
      if (known) return known;
      const row = await this.read(reservationId);
      if (!row || !isUpcoming(row)) return refused('not_found');
      if (row.lock_no !== lockNo) return refused('already_changed');
      // 店の返事が要る変更。台帳は変えずに、受付箱へ «変更の希望» を出す
      const needsStore =
        mode === 'request' ||
        row.payment_status !== 'none' ||
        isFromMedia({ source: row.source as 'site_controller' });
      if (needsStore) {
        await this.note(idempotencyKey, 'voice_change_request', {
          reservationId,
          isUrgent: true,
        });
        return {
          status: 'requested',
          reservationId,
          code: row.code,
          lockNo,
        };
      }
      const changes = this.changesOf(row, booking);
      if (Object.keys(changes).length === 0) {
        return this.written(reservationId);
      }
      await this.on.clock.releaseHolds(this.call.storeId, booking.serviceDate);
      return this.writeChange(
        booking.serviceDate,
        { reservationId, lockNo, idempotencyKey },
        { type: 'reservation.update', id: reservationId, changes },
      );
    });

  cancelBooking: VoiceLedger['cancelBooking'] = ({
    idempotencyKey,
    reservationId,
    lockNo,
  }) =>
    this.step('cancelBooking', { reservationId }, async () => {
      this.requireReal();
      this.targets.set(idempotencyKey, reservationId);
      const known = await this.answerOf(idempotencyKey);
      if (known) return known;
      const row = await this.read(reservationId);
      if (!row || !isUpcoming(row)) return refused('not_found');
      if (row.lock_no !== lockNo) return refused('already_changed');
      // 取消料がかかる予約は、額を見せて同意をもらえない電話では取り消さない
      const preview = await this.on.payments.cancelPreview({
        storeId: this.call.storeId,
        reservationId,
      });
      if (
        (preview?.fee.feeMinor ?? 0) > 0 ||
        isFromMedia({ source: row.source as 'site_controller' })
      ) {
        await this.note(idempotencyKey, 'voice_cancel_request', {
          reservationId,
          isUrgent: true,
        });
        return {
          status: 'requested',
          reservationId,
          code: row.code,
          lockNo,
        };
      }
      // 店の外からの取消は、台帳が受付箱にも «取消» を 1 件出す
      return this.writeChange(
        dateOf(row.service_date),
        { reservationId, lockNo, idempotencyKey },
        { type: 'reservation.action', id: reservationId, action: 'cancel' },
      );
    });

  findByIdempotencyKey: VoiceLedger['findByIdempotencyKey'] = (key) =>
    this.step('findByIdempotencyKey', {}, () => this.answerOf(key));

  // ---- 予約を探す・店へ残す ----

  findBookings: VoiceLedger['findBookings'] = ({ phoneE164, code }) =>
    this.step('findBookings', { byCode: code !== null }, async () => {
      // 試す人が番号を言うだけで、本物の客の予約を引けるようにしない。探せるのは練習用の店だけ
      if (this.call.isDryRun && !this.profile.guestStore.isDemo) return [];
      const rows = await this.db.reservations.findMany({
        where: {
          store_id: this.call.storeId,
          status: { in: ['requested', 'confirmed'] },
          start_at: { gt: new Date() },
          OR: [
            ...(phoneE164 ? [{ guest_phone_e164: phoneE164 }] : []),
            ...(code ? [{ code: normalizeHumanCode(code) }] : []),
          ],
        },
        select: BOOKING,
        orderBy: { start_at: 'asc' },
        take: 20,
      });
      return rows.map((row) => this.bookingOf(row));
    });

  addToWaitlist: VoiceLedger['addToWaitlist'] = (input) =>
    this.step(
      'addToWaitlist',
      { serviceDate: input.serviceDate, partySize: input.partySize },
      async () => {
        const { storeId, callId, isDryRun } = this.call;
        if (isDryRun) return { ticketNo: null };
        const { serviceDate, fromMinute, toMinute, partySize } = input;
        const id = uuidFrom(callId, 'wait', serviceDate, fromMinute, partySize);
        const at = (minute: number) =>
          toInstant(serviceDate, minute, this.profile.store.timeZone).getTime();
        const result = await this.write(serviceDate, id, {
          type: 'waitlist.add',
          entry: {
            id,
            kind: 'cancellation',
            partySize,
            guestName: input.guestName ?? 'お名前なし（お電話）',
            guestPhoneE164: input.phoneE164,
            guestLanguage: 'ja',
            desiredFromMs: at(fromMinute),
            desiredToMs: at(toMinute),
          },
        });
        if (result.reason) throw new Error(`WAITLIST_${result.reason.code}`);
        const row = await this.db.waitlist.findFirst({
          where: { id, store_id: storeId },
          select: { ticket_no: true },
        });
        return { ticketNo: row?.ticket_no ?? null };
      },
    );

  takeMessage: VoiceLedger['takeMessage'] = (message) =>
    this.step('takeMessage', messageArgs(message), () =>
      this.note(message.idempotencyKey, `voice_${message.kind}`, message),
    );

  transfer: VoiceLedger['transfer'] = ({ callId, reason }) =>
    this.step('transfer', { reason }, async () => {
      const toPhoneE164 = this.profile.settings.transferPhoneE164;
      if (!toPhoneE164) return { status: 'no_answer' };
      return {
        status: await this.on.transfer.connect({ callId, toPhoneE164 }),
      };
    });

  // ---- 中身 ----

  /** やり取りを記録しながら実行する。例外はそのまま上げる（会話の側が «分からない» として扱う） */
  private async step<T>(
    name: LedgerStep['name'],
    args: Prisma.InputJsonObject,
    run: () => Promise<T>,
  ): Promise<T> {
    const startedMs = performance.now();
    const note = (
      isOk: boolean,
      code: string | null,
      result: Prisma.InputJsonObject = {},
    ) =>
      this.steps.push({
        name,
        args,
        result,
        isOk,
        code,
        latencyMs: Math.round(performance.now() - startedMs),
      });
    try {
      const answer = await run();
      const { status, reason, reservationId } = (answer ?? {}) as {
        status?: string;
        reason?: string;
        reservationId?: string;
      };
      note(reason === undefined, reason ?? null, {
        ...(status ? { status } : {}),
        ...(reservationId ? { reservationId } : {}),
      });
      return answer;
    } catch (error) {
      note(false, (error as Error).name);
      throw error;
    }
  }

  private requireReal(): void {
    if (this.call.isDryRun) throw new Error('VOICE_DRY_RUN_CANNOT_WRITE');
  }

  private write(
    serviceDate: string,
    mutationId: string,
    command: LedgerCommand,
    alongside?: (tx: Tx, written: LedgerWritten) => Promise<void>,
  ): Promise<LedgerWriteResult> {
    return this.on.writer.write({
      storeId: this.call.storeId,
      mutationId,
      serviceDate,
      command,
      channel: 'ai',
      actor: { kind: 'voice_ai', callId: this.call.callId },
      alongside,
    });
  }

  /** 復唱したときの版のままのときだけ当てる。確かめと書き込みを、店の行をロックした中で同時に行う */
  private async writeChange(
    serviceDate: string,
    target: { reservationId: string; lockNo: number; idempotencyKey: string },
    command: LedgerCommand,
  ): Promise<WriteAnswer> {
    const { reservationId, lockNo } = target;
    try {
      const result = await this.write(
        serviceDate,
        commitIdOf(target.idempotencyKey),
        command,
        (_tx, { before }) => {
          const isSame = before.reservations[reservationId]?.lockNo === lockNo;
          return isSame
            ? Promise.resolve()
            : Promise.reject(new AlreadyChanged());
        },
      );
      if (result.reason) return refused(writeRefusalOf(result.reason.code));
      if (NOT_APPLIED.has(result.code)) return refused('already_changed');
      return await this.written(reservationId);
    } catch (error) {
      if (error instanceof AlreadyChanged) return refused('already_changed');
      throw error;
    }
  }

  private read(id: string): Promise<Row | null> {
    return this.db.reservations.findFirst({
      where: { id, store_id: this.call.storeId },
      select: BOOKING,
    });
  }

  private async written(id: string): Promise<WriteAnswer> {
    const row = await this.read(id);
    if (!row) throw new Error('VOICE_WRITTEN_ROW_MISSING');
    return {
      status: row.status === 'requested' ? 'requested' : 'confirmed',
      reservationId: id,
      code: row.code,
      lockNo: row.lock_no,
    };
  }

  /** この冪等キーの書き込みが済んでいれば、そのときと同じ答え */
  private async answerOf(key: string): Promise<WriteAnswer | null> {
    const reservationId = this.targets.get(key);
    if (!reservationId) return null;
    const done = await this.db.client_mutations.findUnique({
      where: {
        store_id_mutation_id: {
          store_id: this.call.storeId,
          mutation_id: commitIdOf(key),
        },
      },
      select: { outcome: true },
    });
    return done && done.outcome !== 'rejected'
      ? this.written(reservationId)
      : null;
  }

  private holdKey = (id = '') => `voice:${this.call.callId}:${id}`;

  /** この通話が押さえている席 */
  private ownHold(): Promise<Row | null> {
    return this.db.reservations.findFirst({
      where: {
        store_id: this.call.storeId,
        status: 'hold',
        hold_expires_at: { gt: new Date() },
        idempotency_key: { startsWith: this.holdKey() },
      },
      select: BOOKING,
    });
  }

  private async liveHold(id: string): Promise<Row | null> {
    const row = await this.read(id);
    const isLive =
      row?.status === 'hold' &&
      (row.hold_expires_at?.getTime() ?? 0) > Date.now();
    return isLive ? row : null;
  }

  private async releaseOwnHold(): Promise<void> {
    const held = await this.ownHold();
    if (!held) return;
    await this.write(dateOf(held.service_date), uuidFrom(held.id, 'release'), {
      type: 'reservation.action',
      id: held.id,
      action: 'cancel',
      cancelReason: 'released',
    });
  }

  private startOf(slot: Pick<VoiceSlot, 'serviceDate' | 'minute'>): number {
    const { timeZone } = this.profile.store;
    return toInstant(slot.serviceDate, slot.minute, timeZone).getTime();
  }

  private coursesOf = ({ courseId, partySize }: VoiceSlot) =>
    courseId === null ? [] : [{ courseId, quantity: partySize }];

  private bookingOf(row: Row): LedgerBooking {
    const { timeZone, dayEndHour } = this.profile.store;
    const at = toServiceTime(row.start_at, timeZone, dayEndHour);
    return {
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
    };
  }

  /**
   * 復唱した中身のうち、いまの予約と違う所だけ。電話では 1 つのコースしか聞かないので、
   * 店の人が何種類か入れてある予約のコースは、客がコースを変えると言ったときだけ触る。
   */
  private changesOf(row: Row, next: BookingSnapshot): ReservationChanges {
    const now = this.bookingOf(row);
    const [line, ...others] = row.reservation_courses;
    const isWholePartyCourse =
      line !== undefined &&
      others.length === 0 &&
      line.quantity === row.party_size;
    const isCourseChanged =
      next.courseId !== now.courseId ||
      (next.partySize !== now.partySize && isWholePartyCourse);
    const isMoved =
      next.serviceDate !== now.serviceDate || next.minute !== now.minute;
    const changed = <T>(from: T, to: T) =>
      JSON.stringify(from) === JSON.stringify(to) ? undefined : to;
    const changes: ReservationChanges = {
      startMs: isMoved ? this.startOf(next) : undefined,
      partySize: changed(now.partySize, next.partySize),
      childCount: changed(now.childCount, next.childCount),
      seatTypeId: changed(now.seatTypeId, next.seatTypeId),
      courses: isCourseChanged ? this.coursesOf(next) : undefined,
      guestName: changed(now.guestName, next.guestName),
      guestPhoneE164: changed(now.guestPhoneE164, next.guestPhoneE164),
      guestRequest: changed(now.request, next.request),
      allergies: changed(now.allergies, next.allergies),
    };
    return Object.fromEntries(
      Object.entries(changes).filter(([, value]) => value !== undefined),
    );
  }

  /** 電話だけでは決めてよいか分からない予約。断らずに受けて、店の人に確かめてもらう */
  private async doubtAbout(booking: BookingSnapshot): Promise<string | null> {
    const { storeId } = this.call;
    const phone = booking.guestPhoneE164;
    const course = booking.courseId
      ? this.profile.today.courses[booking.courseId]
      : undefined;
    const [blocked, upcoming, terms] = await Promise.all([
      this.db.guests.count({
        where: {
          organization_id: this.profile.guestStore.organizationId,
          is_blocked: true,
          anonymized_at: null,
          phone_e164: phone,
        },
      }),
      this.db.reservations.count({
        where: {
          store_id: storeId,
          status: { in: ['requested', 'confirmed'] },
          start_at: { gt: new Date() },
          created_by_kind: { in: ['guest', 'guest_ai', 'voice_ai'] },
          guest_phone_e164: phone,
        },
      }),
      this.on.payments.termsFor({
        storeId,
        startMs: this.startOf(booking),
        serviceDate: booking.serviceDate,
        partySize: booking.partySize,
        courses: course
          ? [
              {
                courseId: course.id,
                quantity: booking.partySize,
                unitAmount: course.priceAmount,
                currency: course.priceCurrency,
              },
            ]
          : [],
      }),
    ]);
    if (blocked > 0) return 'voice_blocked_guest';
    if (upcoming >= MAX_UPCOMING_PER_PHONE) return 'voice_many_bookings';
    return terms && terms.kind !== 'none' ? 'voice_card_needed' : null;
  }

  /**
   * 受付箱に 1 件。同じ冪等キーの 2 回目は何もしない。
   * 受付箱は店の全員の端末に写しが残るので、客の番号と話の中身は入れず、通話を開いて読んでもらう
   */
  private async note(
    key: string,
    code: string,
    item: { reservationId: string | null; isUrgent: boolean },
  ): Promise<void> {
    const { storeId, callId, isDryRun } = this.call;
    if (isDryRun) return;
    const id = uuidFrom(key, 'inbox');
    const seq = await this.on.transaction.run(async (tx) => {
      const known = await tx.inbox_items.count({ where: { id } });
      if (known > 0) return null;
      return this.on.writer.addInboxItem(tx, storeId, {
        id,
        kind: 'voice',
        reservationId: item.reservationId,
        payload: { code, callId, isUrgent: item.isUrgent },
      });
    });
    if (seq !== null) this.on.writer.announce(storeId, seq);
  }

  // ---- 空きの判定 ----

  /** 入るなら null。判定は客の予約画面と同じ shared/domain/ledger */
  private async judge(
    slot: VoiceSlot,
    exceptId: string | null,
  ): Promise<SlotRefusal | null> {
    const { storeId } = this.call;
    if (this.profile.reception !== 'open') {
      return this.refusal(slot, 'web_closed', exceptId);
    }
    const held = this.call.isDryRun ? null : await this.ownHold();
    const [state] = await this.on.availability.readDays(
      storeId,
      [slot.serviceDate],
      exceptId ? [exceptId] : [],
    );
    const nowMs = Date.now();
    const placed = judgePlacement(
      withoutHold(state, held?.id),
      this.startOf(slot),
      {
        nowMs,
        channel: 'ai',
        partySize: slot.partySize,
        seatTypeId: slot.seatTypeId,
        courses: this.coursesOf(slot),
        exceptId: exceptId ?? undefined,
        isStoreOffline: await this.on.repository.isStoreOffline(
          this.db,
          state,
          nowMs,
        ),
      },
    );
    return placed.isAvailable
      ? null
      : this.refusal(slot, placed.reason ?? 'full', exceptId);
  }

  private async refusal(
    slot: VoiceSlot,
    reason: SlotRefusal['reason'],
    exceptId: string | null,
  ): Promise<SlotRefusal> {
    const alternatives =
      reason === 'web_closed' ? [] : await this.offersNear(slot, exceptId);
    if (!this.call.isDryRun) {
      const isSameDay = (offer: SlotOffer) =>
        offer.serviceDate === slot.serviceDate;
      const timeOf = (offer: SlotOffer) => ({
        startMs: this.startOf(offer),
        minute: offer.minute,
      });
      await this.on.declined.record(this.call.callId, {
        storeId: this.call.storeId,
        serviceDate: slot.serviceDate,
        minute: slot.minute,
        partySize: slot.partySize,
        source: 'ai_voice',
        reason,
        alternatives: {
          times: alternatives
            .filter(isSameDay)
            .map((offer) => ({ ...timeOf(offer), isFew: false })),
          days: alternatives
            .filter((offer) => !isSameDay(offer))
            .map((offer) => ({ ...timeOf(offer), date: offer.serviceDate })),
          seatTypes: [],
          stores: [],
          canWait: false,
        },
      });
    }
    return { status: 'unavailable', reason, alternatives };
  }

  /** 前後の日も合わせて、いま受けられる枠から近いものを選ぶ */
  private async offersNear(
    slot: VoiceSlot,
    exceptId: string | null,
  ): Promise<SlotOffer[]> {
    const { today, store } = this.profile;
    const lastDate = addDays(today.serviceDate, store.maxDaysAhead);
    const dates: string[] = [];
    for (let i = -NEAR_DAYS; i <= NEAR_DAYS; i++) {
      const date = addDays(slot.serviceDate, i);
      if (today.serviceDate <= date && date <= lastDate) dates.push(date);
    }
    const [states, held] = await Promise.all([
      this.on.availability.readDays(
        this.call.storeId,
        dates,
        exceptId ? [exceptId] : [],
      ),
      this.call.isDryRun ? null : this.ownHold(),
    ]);
    const seatTypeIds = new Set(
      slot.seatTypeId === null
        ? [null]
        : [slot.seatTypeId, ...store.seatTypes.map(({ id }) => id)],
    );
    const open: SlotOffer[] = [];
    for (const state of states) {
      for (const seatTypeId of seatTypeIds) {
        const { slots } = await this.on.availability.judgeDay(
          withoutHold(state, held?.id),
          {
            partySize: slot.partySize,
            childCount: slot.childCount,
            seatTypeId,
            courses: this.coursesOf(slot),
          },
          { exceptReservationId: exceptId ?? undefined },
        );
        for (const found of slots) {
          if (!found.isAvailable) continue;
          open.push({
            serviceDate: state.serviceDate,
            minute: found.minute,
            seatTypeId,
          });
        }
      }
    }
    const { serviceDate, minute, seatTypeId } = slot;
    return pickAlternatives({ serviceDate, minute, seatTypeId }, open);
  }
}

/** 台帳は変えずに、店の受付箱へ知らせただけの結果 */
const NOT_APPLIED: ReadonlySet<string> = new Set([
  'changed_after_end',
  'cancel_after_arrival',
  'cancel_after_no_show',
]);
const commitIdOf = (idempotencyKey: string) =>
  uuidFrom(idempotencyKey, 'commit');
const refused = (reason: WriteRefusal): WriteAnswer => ({
  status: 'refused',
  reason,
});
const dateOf = (date: Date) => date.toISOString().slice(0, 10);
const isUpcoming = (row: Row) =>
  ['requested', 'confirmed'].includes(row.status) &&
  row.start_at.getTime() > Date.now();
const isSameSlot = (a: VoiceSlot, b: VoiceSlot) =>
  a.serviceDate === b.serviceDate &&
  a.minute === b.minute &&
  a.partySize === b.partySize &&
  a.childCount === b.childCount &&
  a.seatTypeId === b.seatTypeId &&
  a.courseId === b.courseId;

/** 自分の仮押さえは «空き» として数える */
function withoutHold(state: LedgerState, holdId: string | undefined) {
  if (!holdId || !state.reservations[holdId]) return state;
  const reservations = { ...state.reservations };
  const seats = { ...state.seats };
  delete reservations[holdId];
  delete seats[holdId];
  return { ...state, reservations, seats };
}

function rejectReasonOf(code: LedgerReasonCode): SlotRefusal['reason'] {
  if (REJECT_REASONS.has(code)) return code as SlotRefusal['reason'];
  if (code === 'day_state') return 'closed_day';
  return code === 'not_found' ? 'course_unavailable' : 'full';
}
function writeRefusalOf(code: LedgerReasonCode): WriteRefusal {
  if (code === 'change_deadline_passed') return 'deadline_passed';
  if (code === 'not_found') return 'not_found';
  return REJECT_REASONS.has(code) ? 'full' : 'already_changed';
}

/** 伝言の中身。通話の記録にだけ残し、会話と同じ日に消える */
const messageArgs = (message: VoiceMessage): Prisma.InputJsonObject => ({
  kind: message.kind,
  body: message.body,
  isUrgent: message.isUrgent,
  phoneE164: message.phoneE164,
  guestName: message.guestName,
  reservationId: message.reservationId,
});
