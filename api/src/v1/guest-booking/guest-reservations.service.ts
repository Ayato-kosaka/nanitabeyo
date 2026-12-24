import { Injectable } from '@nestjs/common';
import type {
  GuestCancelPreview,
  guestCancelInput,
  GuestChangeInput,
  guestChangeSlotsInput,
  GuestReservation,
  GuestReservationList,
  GuestSlots,
} from '@shared/contracts/guestBooking';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import { toServiceTime } from '@shared/domain/serviceDate';
import type { z } from 'zod';
import { BusinessTransaction, conflict } from '../../core/business';
import { BookingPayments } from '../business/payments/booking-payments';
import { GuestAvailability } from './guest-availability';
import type { GuestCaller } from './guest-caller';
import { GuestLedger, GuestRefusal } from './guest-ledger';
import {
  GUEST_RESERVATION_SELECT,
  type GuestReservationRow,
  manageTokenOf,
  openById,
  openByToken,
  serviceDateText,
  statusOf,
  toGuestReservation,
} from './guest-reservation-view';
import { type GuestStore, GuestStores } from './guest-stores';

/** 日時・人数・席を変えるもの（席の取り直しと、カードの決まりの見せ直しが要る） */
const SCHEDULE_FIELDS = [
  'startMs',
  'partySize',
  'childCount',
  'seatTypeId',
  'courses',
] as const;

/** #2194 客が、鍵（リンク）で自分の予約を見る・変える・取り消す */
@Injectable()
export class GuestReservationsService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly stores: GuestStores,
    private readonly availability: GuestAvailability,
    private readonly ledger: GuestLedger,
    private readonly payments: BookingPayments,
  ) {}

  async read(token: string): Promise<GuestReservation> {
    const { row, store } = await this.open(token);
    return this.view(row, store);
  }

  private async open(token: string) {
    const { db } = this.transaction;
    const row = await openByToken(db, token);
    return { row, store: await this.stores.ofReservation(db, row.store_id) };
  }

  private async view(
    row: GuestReservationRow,
    store: GuestStore,
  ): Promise<GuestReservation> {
    const money = { storeId: store.storeId, reservationId: row.id };
    const isOver = row.status === 'cancelled' || row.status === 'no_show';
    const [settings, texts, payment, settlement] = await Promise.all([
      this.availability.settingsOf(store),
      this.transaction.db.store_settings.findUniqueOrThrow({
        where: { store_id: store.storeId },
        select: { cancel_policy_text: true },
      }),
      this.payments.currentStep(money),
      isOver ? this.payments.settlementOf(money) : null,
    ]);
    return toGuestReservation(row, store, settings, {
      cancelPolicyText: texts.cancel_policy_text,
      payment,
      settlement,
    });
  }

  // ---- 変更 ----

  async slots(
    token: string,
    input: z.output<typeof guestChangeSlotsInput>,
  ): Promise<GuestSlots> {
    const { row, store } = await this.open(token);
    const partySize = input.partySize ?? row.party_size;
    return this.availability.slots(
      store,
      {
        date: input.date,
        minute: input.minute,
        partySize,
        childCount: Math.min(row.child_count, partySize),
        seatTypeId: row.seat_types?.id ?? null,
        courses: ordersOf(row),
      },
      { exceptReservationId: row.id },
    );
  }

  async change(
    token: string,
    input: GuestChangeInput,
    caller: GuestCaller,
  ): Promise<GuestReservation> {
    const { row, store } = await this.open(token);
    this.requireEditable(row);
    const {
      agreedPolicyId: _agreed,
      request,
      allergies,
      occasion,
      ...schedule
    } = input;
    const startMs = schedule.startMs ?? row.start_at.getTime();
    const settings = await this.availability.settingsOf(store);
    const { serviceDate, minute } = toServiceTime(
      new Date(startMs),
      store.timeZone,
      settings.dayEndHour,
    );
    const isScheduleChange = SCHEDULE_FIELDS.some(
      (field) => schedule[field] !== undefined,
    );
    if (isScheduleChange) {
      await this.requireSameTerms(row, store, input, { startMs, serviceDate });
    }
    try {
      await this.write(row, store, caller, serviceDate, isScheduleChange, {
        type: 'reservation.update',
        id: row.id,
        changes: {
          ...schedule,
          guestRequest: request,
          allergies,
          occasion,
        },
      });
    } catch (error) {
      if (!(error instanceof GuestRefusal) || !isScheduleChange) throw error;
      const { alternatives } = await this.slots(token, {
        date: serviceDate,
        minute,
        partySize: schedule.partySize,
      });
      throw new GuestRefusal(error.reason, { alternatives });
    }
    return this.reread(row, store);
  }

  /**
   * カードを預かっている予約は、同意した上限の中でだけ客が自分で変えられる。
   * 上限が上がる変更（人数を増やす・高いコースにする）は、同意とカードの手続きをやり直さないと請求できないので、
   * 黙って受けずに断る
   */
  private async requireSameTerms(
    row: GuestReservationRow,
    store: GuestStore,
    input: GuestChangeInput,
    at: { startMs: number; serviceDate: string },
  ): Promise<void> {
    if (row.payment_status === 'none') return;
    const booked = row.reservation_courses.map((line) => ({
      courseId: line.course_id,
      quantity: line.quantity,
      unitAmount: line.unit_amount === null ? null : Number(line.unit_amount),
      currency: line.currency,
    }));
    const { storeId } = store;
    const [agreed, changed] = await Promise.all([
      this.payments.termsFor({
        storeId,
        startMs: row.start_at.getTime(),
        serviceDate: serviceDateText(row.service_date),
        partySize: row.party_size,
        courses: booked,
      }),
      this.payments.termsFor({
        storeId,
        ...at,
        partySize: input.partySize ?? row.party_size,
        courses: input.courses
          ? await this.pricesOf(storeId, input.courses)
          : booked,
      }),
    ]);
    if (changed && changed.maxFeeMinor > (agreed?.maxFeeMinor ?? 0)) {
      throw conflict('NEW_CONSENT_REQUIRED', undefined, { terms: changed });
    }
  }

  private async pricesOf(
    storeId: string,
    orders: NonNullable<GuestChangeInput['courses']>,
  ) {
    const rows = await this.transaction.db.courses.findMany({
      where: {
        store_id: storeId,
        id: { in: orders.map((order) => order.courseId) },
      },
      select: { id: true, price_amount: true, price_currency: true },
    });
    return orders.map(({ courseId, quantity }) => {
      const course = rows.find((item) => item.id === courseId);
      const price = course?.price_amount ?? null;
      return {
        courseId,
        quantity,
        unitAmount: price === null ? null : Number(price),
        currency: course?.price_currency,
      };
    });
  }

  // ---- 取消・連絡 ----

  async cancelPreview(token: string): Promise<GuestCancelPreview> {
    const { row } = await this.open(token);
    return this.previewOf(row);
  }

  private async previewOf(
    row: GuestReservationRow,
  ): Promise<GuestCancelPreview> {
    const preview = await this.payments.cancelPreview({
      storeId: row.store_id,
      reservationId: row.id,
    });
    return preview ?? NO_FEE;
  }

  async cancel(
    token: string,
    input: z.output<typeof guestCancelInput>,
    caller: GuestCaller,
  ): Promise<GuestReservation> {
    const { row, store } = await this.open(token);
    if (statusOf(row) === 'cancelled') return this.view(row, store);
    if (statusOf(row) !== 'hold') this.requireEditable(row);
    const preview = await this.previewOf(row);
    if (preview.fee.feeMinor > input.shownFeeMinor) {
      throw conflict('FEE_CHANGED', undefined, { preview });
    }
    await this.write(
      row,
      store,
      caller,
      serviceDateText(row.service_date),
      false,
      {
        type: 'reservation.action',
        id: row.id,
        action: 'cancel',
        cancelReason: input.reason ?? null,
      },
    );
    return this.reread(row, store);
  }

  /** 遅れる連絡。変更の締切のあとでも受ける */
  async late(
    token: string,
    minutes: number,
    caller: GuestCaller,
  ): Promise<GuestReservation> {
    const { row, store } = await this.open(token);
    this.requireEditable(row);
    await this.write(
      row,
      store,
      caller,
      serviceDateText(row.service_date),
      false,
      {
        type: 'reservation.update',
        id: row.id,
        changes: { lateMinutes: minutes },
      },
    );
    return this.reread(row, store);
  }

  /** 前日の確認への «行きます» */
  async reconfirm(
    token: string,
    caller: GuestCaller,
  ): Promise<GuestReservation> {
    const { row, store } = await this.open(token);
    this.requireEditable(row);
    if (row.guest_confirmed_at === null) {
      await this.write(
        row,
        store,
        caller,
        serviceDateText(row.service_date),
        false,
        {
          type: 'reservation.mark',
          id: row.id,
          mark: 'guest_confirmed',
          isOn: true,
        },
      );
    }
    return this.reread(row, store);
  }

  /** もう来店した・取り消した予約に、客の操作を届けない（台帳は人が確かめることとして受信箱に残してしまう） */
  private requireEditable(row: GuestReservationRow): void {
    const status = statusOf(row);
    if (status !== 'requested' && status !== 'confirmed') {
      throw new GuestRefusal('invalid_transition');
    }
    if (row.source === 'site_controller') throw new GuestRefusal('media_owned');
  }

  private write(
    row: GuestReservationRow,
    store: GuestStore,
    caller: GuestCaller,
    serviceDate: string,
    takesSeat: boolean,
    command: LedgerCommand,
  ) {
    return this.ledger.write({
      store,
      serviceDate,
      caller,
      takesSeat,
      command,
    });
  }

  private async reread(row: GuestReservationRow, store: GuestStore) {
    return this.view(await openById(this.transaction.db, row.id), store);
  }

  // ---- 一覧 ----

  /** ログイン中（匿名を含む）の人が入れた予約。これからのものが先、過ぎたものは新しい順 */
  async mine(userId: string): Promise<GuestReservationList> {
    const { db } = this.transaction;
    const where = {
      created_by_kind: { in: ['guest', 'guest_ai'] },
      created_by_id: userId,
      status: { notIn: ['hold', 'deleted'] },
    };
    const now = new Date();
    const select = GUEST_RESERVATION_SELECT;
    const [upcoming, past] = await Promise.all([
      db.reservations.findMany({
        where: { ...where, end_at: { gt: now } },
        orderBy: { start_at: 'asc' },
        take: 50,
        select,
      }),
      db.reservations.findMany({
        where: { ...where, end_at: { lte: now } },
        orderBy: { start_at: 'desc' },
        take: 50,
        select,
      }),
    ]);
    const rows = [...upcoming, ...past];
    const stores = new Map(
      await Promise.all(
        [...new Set(rows.map((row) => row.store_id))].map(
          async (id) => [id, await this.stores.ofReservation(db, id)] as const,
        ),
      ),
    );
    return {
      items: rows.map((row) => {
        const store = stores.get(row.store_id)!;
        return {
          id: row.id,
          code: row.code,
          status: statusOf(row),
          storeKey: store.isOpenToGuests ? store.key : null,
          restaurantId: store.restaurantId,
          storeName: store.name,
          timeZone: store.timeZone,
          startMs: row.start_at.getTime(),
          endMs: row.end_at.getTime(),
          partySize: row.party_size,
          isPractice: store.isDemo,
          token: manageTokenOf(row.id),
        };
      }),
    };
  }
}

const ordersOf = (row: GuestReservationRow) =>
  row.reservation_courses.flatMap((line) =>
    line.course_id
      ? [{ courseId: line.course_id, quantity: line.quantity }]
      : [],
  );

const NO_FEE: GuestCancelPreview = {
  fee: {
    feeMinor: 0,
    reason: 'no_basis',
    rateBp: 0,
    baseMinor: 0,
    tier: null,
    isCapped: false,
    currency: 'JPY',
  },
  refund: { refundMinor: 0, keptMinor: 0, uncollectedMinor: 0, lines: [] },
  next: null,
};
