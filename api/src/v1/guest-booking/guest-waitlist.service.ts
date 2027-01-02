import { Injectable } from '@nestjs/common';
import type {
  GuestCreateResult,
  GuestWait,
  guestWaitAcceptInput,
  guestWaitInput,
} from '@shared/contracts/guestBooking';
import { nearestOpenSlots } from '@shared/domain/guestBooking';
import { slotsOf } from '@shared/domain/ledger/select';
import { toInstant, toServiceTime } from '@shared/domain/serviceDate';
import type { z } from 'zod';
import {
  BusinessTransaction,
  conflict,
  notFound,
  type Tx,
} from '../../core/business';
import { whereOfGuestLink } from '../../core/business/guest-links';
import { hashSecret, humanCodeFrom } from '../../core/business/secrets';
import {
  hasAppNotices,
  readWaitingUserId,
} from '../guest-notices/notice-outbox';
import { DeclinedRequests } from './declined-requests';
import { GuestAvailability } from './guest-availability';
import { type GuestCaller, userIdOf } from './guest-caller';
import { requireNoticeAddress } from './guest-contact';
import { GuestLedger, GuestRefusal } from './guest-ledger';
import {
  manageTokenOf,
  serviceDateText,
  waitTokenOf,
} from './guest-reservation-view';
import { type GuestStore, GuestStores } from './guest-stores';

/** 同じ連絡先で、1 つの店に同時に入れておける待ち */
const MAX_WAITS_PER_CONTACT = 5;
const DAY = 24 * 60 * 60_000;

type Entry = NonNullable<Awaited<ReturnType<typeof findEntry>>>;
const findEntry = async (tx: Tx, token: string) =>
  tx.waitlist.findFirst({
    where: await whereOfGuestLink(tx, token, 'token_hash'),
    include: {
      reservations: {
        select: { id: true, code: true, status: true, start_at: true },
      },
    },
  });

/** #2194 客のキャンセル待ち。空いたら店から知らせが届き、期限までに受ければ予約になる */
@Injectable()
export class GuestWaitlistService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly stores: GuestStores,
    private readonly availability: GuestAvailability,
    private readonly ledger: GuestLedger,
    private readonly declined: DeclinedRequests,
  ) {}

  async join(
    key: string,
    input: z.output<typeof guestWaitInput>,
    caller: GuestCaller,
  ): Promise<GuestWait> {
    await requireNoticeAddress(input, () =>
      hasAppNotices(this.transaction.db, userIdOf(caller)),
    );
    const store = await this.stores.get(key);
    const [settings, page] = await Promise.all([
      this.availability.settingsOf(store),
      this.availability.page(key, caller.language),
    ]);
    const isInRange =
      input.date >= page.firstDate && input.date <= page.lastDate;
    if (!page.isWaitlistOpen || !isInRange) {
      throw new GuestRefusal('web_closed');
    }
    const { partySize } = input;
    if (partySize < page.minParty || page.maxParty < partySize) {
      throw new GuestRefusal('party_out_of_range');
    }
    const isKnown = (rows: readonly { id: string }[], id?: string | null) =>
      !id || rows.some((row) => row.id === id);
    if (!isKnown(page.seatTypes, input.seatTypeId)) {
      throw new GuestRefusal('no_table_for_party');
    }
    if (!isKnown(page.courses, input.courseId)) {
      throw new GuestRefusal('course_unavailable');
    }
    await this.checkCount(store, input);
    const at = (minute: number) =>
      toInstant(input.date, minute, store.timeZone).getTime();
    const token = waitTokenOf(input.id);
    await this.ledger.write({
      store,
      serviceDate: input.date,
      caller,
      mutationId: input.id,
      command: {
        type: 'waitlist.add',
        entry: {
          id: input.id,
          kind: 'cancellation',
          partySize,
          guestName: input.name,
          guestPhoneE164: input.phoneE164 ?? null,
          guestEmail: input.email ?? null,
          guestLanguage: input.language,
          seatTypeId: input.seatTypeId ?? null,
          courseId: input.courseId ?? null,
          desiredFromMs: at(input.fromMinute),
          desiredToMs: at(input.toMinute),
        },
      },
      alongside: async (tx) => {
        await tx.waitlist.update({
          where: { id: input.id },
          data: { token_hash: hashSecret(token) },
          select: { id: true },
        });
      },
    });
    // 待ちに入った = その時刻は取れなかった。画面が空きを聞かずに直接ここへ来ることもある
    await this.declined.record(caller.visitor, {
      storeId: store.storeId,
      serviceDate: input.date,
      minute: input.fromMinute,
      partySize,
      source: caller.source ?? 'store_page',
      reason: 'full',
      alternatives: {
        times: [],
        days: [],
        seatTypes: [],
        stores: [],
        canWait: settings.waitlistEnabled,
      },
    });
    return this.read(token);
  }

  private async checkCount(
    store: GuestStore,
    input: z.output<typeof guestWaitInput>,
  ): Promise<void> {
    const count = await this.transaction.db.waitlist.count({
      where: {
        store_id: store.storeId,
        status: { in: ['waiting', 'notified'] },
        id: { not: input.id },
        OR: [
          ...(input.phoneE164 ? [{ guest_phone_e164: input.phoneE164 }] : []),
          ...(input.email ? [{ guest_email: input.email }] : []),
        ],
      },
    });
    if (count >= MAX_WAITS_PER_CONTACT) throw conflict('GUEST_LIMIT_REACHED');
  }

  async read(token: string): Promise<GuestWait> {
    const { entry, store } = await this.open(token);
    const { status } = entry;
    const isOver = ['left', 'expired', 'seated'].includes(status);
    const offer =
      status === 'notified' ? await this.offerOf(entry, store) : null;
    return {
      token,
      status: isOver
        ? 'closed'
        : (status as Exclude<GuestWait['status'], 'closed'>),
      storeKey: store.isOpenToGuests ? store.key : null,
      storeName: store.name,
      storePhone: store.phone,
      timeZone: store.timeZone,
      date: serviceDateText(entry.service_date),
      fromMs: entry.desired_from?.getTime() ?? null,
      toMs: entry.desired_to?.getTime() ?? null,
      partySize: entry.party_size,
      hasEmail: entry.guest_email !== null,
      offer,
      reservationToken:
        status === 'booked' && entry.reservation_id
          ? manageTokenOf(entry.reservation_id)
          : null,
    };
  }

  private async open(token: string) {
    const { db } = this.transaction;
    const entry = await findEntry(db, token);
    // 日が過ぎて 1 週間たった待ちは、リンクを知っていても開かない
    if (!entry || Date.now() - entry.service_date.getTime() > 8 * DAY) {
      throw notFound('RESERVATION_NOT_FOUND');
    }
    return {
      entry,
      store: await this.stores.ofReservation(db, entry.store_id),
    };
  }

  /**
   * 客に出す時刻。店が席を押さえて知らせたなら、その時刻。
   * 時刻を決めずに知らせただけなら、希望の幅の中でいま空いている、いちばん近い時刻
   */
  private async offerOf(
    entry: Entry,
    store: GuestStore,
  ): Promise<GuestWait['offer']> {
    const expiresMs = entry.offer_expires_at?.getTime() ?? 0;
    if (expiresMs <= Date.now()) return null;
    const { dayEndHour } = await this.availability.settingsOf(store);
    const held = entry.reservations;
    if (held?.status === 'hold') {
      const { minute } = toServiceTime(
        held.start_at,
        store.timeZone,
        dayEndHour,
      );
      return { startMs: held.start_at.getTime(), minute, expiresMs };
    }
    const [state] = await this.availability.readDays(store.storeId, [
      serviceDateText(entry.service_date),
    ]);
    const fromMs = entry.desired_from?.getTime() ?? 0;
    const toMs = entry.desired_to?.getTime() ?? Infinity;
    const { slots } = slotsOf(state, {
      nowMs: Date.now(),
      channel: 'web',
      partySize: entry.party_size,
      seatTypeId: entry.seat_type_id,
      courses: coursesOf(entry),
      ignoresLead: true,
    });
    const wanted = slots.filter(
      ({ startMs }) => fromMs <= startMs && startMs <= toMs,
    );
    const [slot] = nearestOpenSlots(wanted, wanted[0]?.minute ?? 0, 1);
    return slot
      ? { startMs: slot.startMs, minute: slot.minute, expiresMs }
      : null;
  }

  async accept(
    token: string,
    input: z.output<typeof guestWaitAcceptInput>,
    caller: GuestCaller,
  ): Promise<GuestCreateResult> {
    const { entry, store } = await this.open(token);
    if (entry.status === 'booked' && entry.reservation_id) {
      return this.bookedResult(entry.reservation_id);
    }
    const offer =
      entry.status === 'notified' ? await this.offerOf(entry, store) : null;
    if (!offer || offer.startMs !== input.startMs) {
      throw conflict('HOLD_EXPIRED');
    }
    const target = {
      store,
      serviceDate: serviceDateText(entry.service_date),
      caller,
      takesSeat: true,
    };
    if (entry.reservations?.status === 'hold') {
      const { id } = entry.reservations;
      await this.ledger.write({
        ...target,
        command: { type: 'waitlist.accept', id: entry.id },
        alongside: (tx) => this.noteAccepted(tx, entry, id, caller),
      });
      return this.bookedResult(id);
    }
    await this.ledger.write({
      ...target,
      command: {
        type: 'waitlist.book',
        id: entry.id,
        reservation: {
          id: input.id,
          code: humanCodeFrom(input.id, 6),
          source: caller.source ?? 'store_page',
          startMs: offer.startMs,
          partySize: entry.party_size,
          seatTypeId: entry.seat_type_id,
          courses: coursesOf(entry),
          details: {
            guestId: entry.guest_id,
            guestName: entry.guest_name,
            guestPhoneE164: entry.guest_phone_e164,
            guestEmail: entry.guest_email,
            guestLanguage: entry.guest_language,
          },
        },
      },
      alongside: (tx) => this.noteAccepted(tx, entry, input.id, caller),
    });
    return this.bookedResult(input.id);
  }

  /**
   * 承諾した予約を、お客様本人の予約にする。
   *
   * #2267 【設計】店舗が席を案内したときに作った予約は、作成者が店舗の担当者になっている。このままでは、アプリの予約の
   * 一覧に表示されず、確定・変更・取消のアプリ内通知も届かない。空席待ちを登録した利用者を優先するのは、
   * アプリで登録し、メールの URL（ログインしていない画面）から承諾する場合があるため
   */
  private async noteAccepted(
    tx: Tx,
    entry: Pick<Entry, 'id' | 'store_id'>,
    reservationId: string,
    caller: GuestCaller,
  ): Promise<void> {
    const waitingUserId = await readWaitingUserId(tx, entry.store_id, entry.id);
    const isByAppUser = await hasAppNotices(tx, waitingUserId);
    await tx.reservations.update({
      where: { id: reservationId },
      data: {
        manage_token_hash: hashSecret(manageTokenOf(reservationId)),
        created_by_kind: isByAppUser ? 'guest' : caller.actor.kind,
        created_by_id: isByAppUser ? waitingUserId : userIdOf(caller),
      },
      select: { id: true },
    });
    await this.declined.recover(tx, caller.visitor, reservationId);
  }

  private async bookedResult(
    reservationId: string,
  ): Promise<GuestCreateResult> {
    const row = await this.transaction.db.reservations.findUniqueOrThrow({
      where: { id: reservationId },
      select: { id: true, code: true, status: true },
    });
    return {
      id: row.id,
      code: row.code,
      status: row.status as GuestCreateResult['status'],
      token: manageTokenOf(row.id),
      payment: null,
    };
  }

  async leave(token: string, caller: GuestCaller): Promise<GuestWait> {
    const { entry, store } = await this.open(token);
    if (entry.status === 'waiting' || entry.status === 'notified') {
      await this.ledger.write({
        store,
        serviceDate: serviceDateText(entry.service_date),
        caller,
        command: { type: 'waitlist.close', id: entry.id, status: 'left' },
      });
    }
    return this.read(token);
  }
}

const coursesOf = (entry: Pick<Entry, 'course_id' | 'party_size'>) =>
  entry.course_id
    ? [{ courseId: entry.course_id, quantity: entry.party_size }]
    : [];
