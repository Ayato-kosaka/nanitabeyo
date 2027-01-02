import { Injectable } from '@nestjs/common';
import {
  checkAnswers,
  type GuestAlternatives,
  type guestConfirmInput,
  type guestCreateInput,
  type GuestCreateResult,
  type GuestHold,
  type guestHoldChangeInput,
  type guestHoldInput,
  type GuestTerms,
} from '@shared/contracts/guestBooking';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import type { ReservationSource } from '@shared/domain/ledger/types';
import { toServiceTime } from '@shared/domain/serviceDate';
import type { z } from 'zod';
import {
  BusinessTransaction,
  conflict,
  tooManyRequests,
  type Tx,
  unprocessable,
} from '../../core/business';
import type { BusinessException } from '../../core/business/business-error';
import { contentHash } from '../../core/business/content-hash';
import { hashSecret, humanCodeFrom } from '../../core/business/secrets';
import { CouponUsesService } from '../business/coupons/coupon-uses.service';
import { BookingPayments } from '../business/payments/booking-payments';
import {
  hasAppNotices,
  isAppReservation,
} from '../guest-notices/notice-outbox';
import { DeclinedRequests } from './declined-requests';
import { GuestAvailability, receptionOf } from './guest-availability';
import { type GuestCaller, userIdOf } from './guest-caller';
import { requireNoticeAddress } from './guest-contact';
import { GuestLedger, GuestRefusal } from './guest-ledger';
import {
  type GuestReservationRow,
  manageTokenOf,
  openById,
  openByToken,
  serviceDateText,
  statusOf,
} from './guest-reservation-view';
import { type GuestStore, GuestStores } from './guest-stores';

type HoldInput = z.output<typeof guestHoldInput>;
type HoldChange = z.output<typeof guestHoldChangeInput>;
type ContactInput = z.output<typeof guestConfirmInput>;
type CreateInput = z.output<typeof guestCreateInput>;
type Party = Pick<
  HoldInput,
  'startMs' | 'partySize' | 'childCount' | 'seatTypeId' | 'courses'
>;

/** 同じ相手が 1 つの店で同時に押さえておける数。店の Wi-Fi のように、何人かが同じ相手に見えることがある */
const MAX_HOLDS_PER_VISITOR = 5;
/**
 * #2281 AI サービスから同時に押さえておける、1 つの店の合計。
 * AI サービスからは相手の IP が分からず、連絡先を変えれば «別の相手» になれるため、店の側で上限を持つ
 */
const MAX_AI_HOLDS_PER_STORE = 10;
/** 同じ電話番号・メールで、1 つの店に入れておける «これからの予約» */
const MAX_UPCOMING_PER_CONTACT = 5;
/** 予約の画面に表示する、お知らせの受信の同意文の版。app-business/app/features/guest/messages.ts の marketing* を変更したら上げる */
const MARKETING_CONSENT_VERSION = '1';

/**
 * #2194 客が予約を作る（仮押さえ → 連絡先 → 確定）。客の画面・AI・電話が同じものを呼ぶ。
 *
 * 【設計】1 回で作る口も、中では仮押さえと確定の 2 つに分ける。決済の手続き・連絡先の検査・
 * 断ったときの案内を、入口ごとに書き直さないため。途中で断ったら、押さえた席をその場で手放す。
 */
@Injectable()
export class GuestBookingService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly stores: GuestStores,
    private readonly availability: GuestAvailability,
    private readonly ledger: GuestLedger,
    private readonly payments: BookingPayments,
    private readonly declined: DeclinedRequests,
    private readonly coupons: CouponUsesService,
  ) {}

  // ---- 仮押さえ ----

  async hold(
    key: string,
    input: HoldInput,
    caller: GuestCaller,
  ): Promise<GuestHold> {
    const store = await this.stores.get(key);
    return this.toHold(await this.place(store, input, caller), store, caller);
  }

  /** 席を押さえるところまで。客へ見せる規約や金額は、呼び出し元が要るときだけ読む */
  private async place(
    store: GuestStore,
    input: HoldInput,
    caller: GuestCaller,
  ): Promise<GuestReservationRow> {
    const settings = await this.requireOpen(store, caller, input);
    await this.checkVisitor(this.transaction.db, store, caller, input.id);
    const { courses, seatTypeId } = input;
    const [origin] = await Promise.all([
      this.originOf(store, input),
      this.checkChoices(store, { courses, seatTypeId }),
    ]);
    const { serviceDate } = this.timeOf(store, settings, input.startMs);
    await this.explainRefusal(store, settings, input, caller, () =>
      this.ledger.write({
        store,
        serviceDate,
        caller,
        mutationId: input.id,
        takesSeat: true,
        command: {
          type: 'reservation.create',
          id: input.id,
          code: humanCodeFrom(input.id, 6),
          source: this.sourceOf(caller, input),
          startMs: input.startMs,
          partySize: input.partySize,
          childCount: input.childCount,
          seatTypeId: seatTypeId ?? null,
          courses,
          acceptsShortStay: input.isShortStay,
          hold: true,
          ...origin,
        },
        alongside: async (tx) => {
          // 同時に送られた分も数える（店の行を押さえてあるので、ここで見た数は動かない）
          await this.checkVisitor(tx, store, caller, input.id);
          await tx.reservations.update({
            where: { id: input.id },
            data: {
              manage_token_hash: hashSecret(manageTokenOf(input.id)),
              idempotency_key: `${visitorKey(caller)}${input.id}`,
            },
            select: { id: true },
          });
        },
      }),
    );
    const row = await openById(this.transaction.db, input.id);
    // 送り直しが、期限の切れたあとに届いた
    if (statusOf(row) === 'cancelled') throw conflict('HOLD_EXPIRED');
    return row;
  }

  /** 選び直し。中身が無ければ «まだ入力中» として延ばすだけ */
  async changeHold(
    token: string,
    input: HoldChange,
    caller: GuestCaller,
  ): Promise<GuestHold> {
    const { row, store } = await this.openHold(token);
    const settings = await this.availability.settingsOf(store);
    const next: Party = {
      startMs: input.startMs ?? row.start_at.getTime(),
      partySize: input.partySize ?? row.party_size,
      childCount:
        input.childCount ??
        Math.min(row.child_count, input.partySize ?? row.party_size),
      seatTypeId:
        input.seatTypeId === undefined
          ? (row.seat_types?.id ?? null)
          : input.seatTypeId,
      courses: input.courses,
    };
    await this.checkChoices(store, {
      courses: input.courses,
      seatTypeId: input.seatTypeId,
    });
    const { serviceDate } = this.timeOf(store, settings, next.startMs);
    const { isShortStay, ...changes } = input;
    const hasChanges = Object.values(changes).some((v) => v !== undefined);
    await this.explainRefusal(store, settings, next, caller, () =>
      this.ledger.write({
        store,
        serviceDate,
        caller,
        takesSeat: hasChanges,
        command: {
          type: 'reservation.update',
          id: row.id,
          changes: hasChanges
            ? { ...changes, childCount: next.childCount }
            : {},
          acceptsShortStay: isShortStay,
        },
      }),
    );
    return this.toHold(
      await openById(this.transaction.db, row.id),
      store,
      caller,
    );
  }

  /** 画面を閉じた・別の店にした。期限を待たずに席を返す */
  async releaseHold(token: string, caller: GuestCaller): Promise<void> {
    const row = await openByToken(this.transaction.db, token);
    if (statusOf(row) !== 'hold') return;
    await this.cancelHold(row, caller);
  }

  private cancelHold(row: GuestReservationRow, caller: GuestCaller) {
    return this.ledger.write({
      store: { storeId: row.store_id },
      serviceDate: serviceDateText(row.service_date),
      caller,
      command: {
        type: 'reservation.action',
        id: row.id,
        action: 'cancel',
        cancelReason: 'released',
      },
    });
  }

  // ---- 確定 ----

  async confirm(
    token: string,
    input: ContactInput,
    caller: GuestCaller,
  ): Promise<GuestCreateResult> {
    const row = await openByToken(this.transaction.db, token);
    const status = statusOf(row);
    // 送り直し。もう決まっているので、同じ返事を返す
    if (status === 'confirmed' || status === 'requested') {
      return this.resultOf(row, null);
    }
    if (status !== 'hold') throw conflict('HOLD_EXPIRED');
    // メールアドレスを加えれば通る。押さえた席は返さない
    await requireNoticeAddress(input, () =>
      isAppReservation(this.transaction.db, row.id),
    );
    const store = await this.stores.ofReservation(
      this.transaction.db,
      row.store_id,
    );
    try {
      await this.checkContact(store, input, caller, row.id);
    } catch (error) {
      // 書き直せば通るのは、質問への答えだけ。ほかは待っても通らないので席を返す
      if ((error as BusinessException).code !== 'ANSWERS_INVALID') {
        await this.cancelHold(row, caller);
      }
      throw error;
    }
    return this.finish(store, row, input, caller);
  }

  /**
   * #2281 予約に、この内容が保存されているか。確定済みの予約への confirm は、内容が違っても 1 回目の結果を返すため、
   * 内容の修正を «確定した» と伝える前に、呼び出し元が確かめる
   */
  async isSaved(token: string, input: ContactInput): Promise<boolean> {
    const { db } = this.transaction;
    const { id } = await openByToken(db, token);
    const saved = await db.reservations.findUniqueOrThrow({
      where: { id },
      select: {
        guest_name: true,
        guest_phone_e164: true,
        guest_email: true,
        guest_request: true,
        allergies: true,
        occasion: true,
        answers: true,
      },
    });
    return (
      contentHash(saved) ===
      contentHash({
        guest_name: input.name,
        guest_phone_e164: input.phoneE164 ?? null,
        guest_email: input.email ?? null,
        guest_request: input.request ?? null,
        allergies: input.allergies,
        occasion: input.occasion ?? null,
        answers: input.answers,
      })
    );
  }

  /** 1 回で作る。AI・電話・«簡単な予約» */
  async create(
    key: string,
    input: CreateInput,
    caller: GuestCaller,
  ): Promise<GuestCreateResult> {
    await requireNoticeAddress(input, () =>
      hasAppNotices(this.transaction.db, userIdOf(caller)),
    );
    const store = await this.stores.get(key);
    // 押さえる前に分かることは、先に全部確かめる（押さえてから断ると、その間ほかの客が取れない）
    await this.checkContact(store, input, caller);
    const row = await this.place(store, input, caller);
    if (statusOf(row) !== 'hold') return this.resultOf(row, null);
    try {
      return await this.finish(store, row, input, caller);
    } catch (error) {
      await this.releaseHold(manageTokenOf(row.id), caller).catch(
        () => undefined,
      );
      throw error;
    }
  }

  /** 連絡先を書き、カードの手続きが要らなければ、そのまま決める */
  private async finish(
    store: GuestStore,
    row: GuestReservationRow,
    input: ContactInput,
    caller: GuestCaller,
  ): Promise<GuestCreateResult> {
    const target = {
      store,
      serviceDate: serviceDateText(row.service_date),
      caller,
    };
    const terms = await this.termsOf(row, store, caller);
    if (terms && needsAgreement(terms, input.agreedPolicyId)) {
      throw conflict('TERMS_CHANGED', undefined, { terms });
    }
    const contact: LedgerCommand = {
      type: 'reservation.update',
      id: row.id,
      changes: {
        guestName: input.name,
        guestPhoneE164: input.phoneE164 ?? null,
        guestEmail: input.email ?? null,
        guestLanguage: input.language,
        guestRequest: input.request ?? null,
        allergies: input.allergies,
        occasion: input.occasion ?? null,
        answers: input.answers,
      },
    };
    const claim = async (tx: Tx) => {
      // 同じ人が何件も同時に送った分も数える
      await this.checkUpcoming(tx, store, input, row.id);
      await this.coupons.claim(tx, {
        store,
        reservationId: row.id,
        serviceDate: target.serviceDate,
        couponId: input.couponId ?? null,
        userId: userIdOf(caller),
        phoneE164: input.phoneE164 ?? null,
        email: input.email ?? null,
      });
    };
    const settings = await this.availability.settingsOf(store);
    const settle: LedgerCommand = {
      type: 'reservation.action',
      id: row.id,
      action: settings.webConfirmMode === 'request' ? 'submit' : 'confirm',
    };
    // カードを預からないと客に見せてあるときは、連絡先と確定を 1 回で書く（店の行を押さえる回数を減らす）
    if (!terms || terms.kind === 'none') {
      await this.ledger.write({
        ...target,
        first: contact,
        command: settle,
        alongside: async (tx) => {
          await claim(tx);
          await this.noteConsents(tx, store, row.id, input, caller);
        },
      });
      return this.resultOf(await openById(this.transaction.db, row.id), null);
    }
    // 決済のある予約は、確定が決済のあとになる。使えないクーポンは、カードの手続きの前に断る
    // お知らせの受信の同意は、連絡先と同時に記録する（決済が済むと、確定はこの処理を通らない）
    await this.ledger.write({
      ...target,
      command: contact,
      isAlongsideAlways: true,
      alongside: async (tx) => {
        await claim(tx);
        await this.noteMarketing(tx, store, row.id, input, caller);
      },
    });
    const payment = await this.payments.begin({
      storeId: store.storeId,
      reservationId: row.id,
      agreedPolicyId: input.agreedPolicyId ?? null,
    });
    if (!payment) {
      await this.ledger.write({
        ...target,
        command: settle,
        alongside: (tx) => this.noteConsents(tx, store, row.id, input, caller),
      });
    }
    return this.resultOf(await openById(this.transaction.db, row.id), payment);
  }

  private async noteConsents(
    tx: Tx,
    store: GuestStore,
    reservationId: string,
    input: ContactInput,
    caller: GuestCaller,
  ): Promise<void> {
    await this.declined.recover(tx, caller.visitor, reservationId);
    await this.noteMarketing(tx, store, reservationId, input, caller);
    if (!input.agreedPolicyId) return;
    await tx.guest_consents.create({
      data: {
        kind: 'cancel_policy',
        version: input.agreedPolicyId,
        store_id: store.storeId,
        reservation_id: reservationId,
        is_granted: true,
        channel: this.sourceOf(caller, {}),
      },
      select: { id: true },
    });
  }

  /** 決済の途中で入力をやり直した場合に、前の回答を残さない。顧客に結び付いた後の同意は変更しない */
  private async noteMarketing(
    tx: Tx,
    store: GuestStore,
    reservationId: string,
    input: ContactInput,
    caller: GuestCaller,
  ): Promise<void> {
    await tx.guest_consents.deleteMany({
      where: {
        reservation_id: reservationId,
        kind: 'marketing',
        guest_id: null,
      },
    });
    if (!input.marketingOptIn) return;
    await tx.guest_consents.create({
      data: {
        kind: 'marketing',
        version: MARKETING_CONSENT_VERSION,
        store_id: store.storeId,
        reservation_id: reservationId,
        is_granted: true,
        channel: this.sourceOf(caller, {}),
      },
      select: { id: true },
    });
  }

  private async resultOf(
    row: GuestReservationRow,
    payment: GuestCreateResult['payment'],
  ): Promise<GuestCreateResult> {
    return {
      id: row.id,
      code: row.code,
      status: statusOf(row),
      token: manageTokenOf(row.id),
      payment:
        payment ??
        (statusOf(row) === 'hold'
          ? await this.payments.currentStep({
              storeId: row.store_id,
              reservationId: row.id,
            })
          : null),
    };
  }

  // ---- 検査 ----

  private async requireOpen(
    store: GuestStore,
    caller: GuestCaller,
    party: Party,
  ) {
    const settings = await this.availability.settingsOf(store);
    if (receptionOf(store, settings, Date.now()).state !== 'open') {
      await this.explainRefusal(store, settings, party, caller, () =>
        Promise.reject(new GuestRefusal('web_closed')),
      );
    }
    return settings;
  }

  private async checkVisitor(
    db: Tx,
    store: GuestStore,
    caller: GuestCaller,
    reservationId: string,
  ): Promise<void> {
    const holds = await db.reservations.count({
      where: {
        store_id: store.storeId,
        status: 'hold',
        hold_expires_at: { gt: new Date() },
        idempotency_key: { startsWith: visitorKey(caller) },
      },
    });
    if (holds >= MAX_HOLDS_PER_VISITOR) throw conflict('GUEST_LIMIT_REACHED');
    if (caller.actor.kind !== 'guest_ai') return;
    const aiHolds = await db.reservations.count({
      where: {
        store_id: store.storeId,
        status: 'hold',
        hold_expires_at: { gt: new Date() },
        created_by_kind: 'guest_ai',
        id: { not: reservationId },
      },
    });
    if (aiHolds >= MAX_AI_HOLDS_PER_STORE) {
      throw tooManyRequests('TOO_MANY_REQUESTS');
    }
  }

  /** ネットに出していないコース・席は、ID を知っていても選べない */
  private async checkChoices(
    store: GuestStore,
    { courses, seatTypeId }: Partial<Pick<Party, 'courses' | 'seatTypeId'>>,
  ): Promise<void> {
    const { db } = this.transaction;
    const where = { store_id: store.storeId, is_web_visible: true };
    if (courses && courses.length > 0) {
      const ids = [...new Set(courses.map((course) => course.courseId))];
      const found = await db.courses.count({
        where: { ...where, id: { in: ids }, is_active: true },
      });
      if (found !== ids.length) throw new GuestRefusal('course_unavailable');
    }
    if (seatTypeId) {
      const found = await db.seat_types.count({
        where: { ...where, id: seatTypeId },
      });
      if (found === 0) throw new GuestRefusal('no_table_for_party');
    }
  }

  /** 質問への答え・来店をお断りしている客・同じ人の予約の数 */
  private async checkContact(
    store: GuestStore,
    input: ContactInput,
    caller: GuestCaller,
    reservationId?: string,
  ): Promise<void> {
    const { db } = this.transaction;
    const [questions, blocked] = await Promise.all([
      this.availability.questions(store.storeId, caller.language),
      db.guests.count({
        where: {
          organization_id: store.organizationId,
          is_blocked: true,
          anonymized_at: null,
          OR: [
            ...(input.phoneE164 ? [{ phone_e164: input.phoneE164 }] : []),
            ...(input.email ? [{ email: input.email }] : []),
          ],
        },
      }),
    ]);
    const problems = checkAnswers(questions, input.answers);
    if (problems.length > 0) {
      throw unprocessable('ANSWERS_INVALID', undefined, { problems });
    }
    // 断っている理由は言わない。画面は «お電話でお問い合わせください» を出す
    if (blocked > 0) throw new GuestRefusal('not_found');
    await this.checkUpcoming(db, store, input, reservationId);
  }

  /** 同じ電話番号・メールで入れておける «これからの予約» の数。確定の手続き中のものも数える */
  private async checkUpcoming(
    db: Tx,
    store: GuestStore,
    { phoneE164, email }: ContactInput,
    exceptId?: string,
  ): Promise<void> {
    const now = new Date();
    const upcoming = await db.reservations.count({
      where: {
        store_id: store.storeId,
        id: { not: exceptId },
        start_at: { gt: now },
        created_by_kind: { in: ['guest', 'guest_ai', 'voice_ai'] },
        AND: [
          {
            OR: [
              { status: { in: ['requested', 'confirmed'] } },
              { status: 'hold', hold_expires_at: { gt: now } },
            ],
          },
          {
            OR: [
              ...(phoneE164 ? [{ guest_phone_e164: phoneE164 }] : []),
              ...(email ? [{ guest_email: email }] : []),
            ],
          },
        ],
      },
    });
    if (upcoming >= MAX_UPCOMING_PER_CONTACT) {
      throw conflict('GUEST_LIMIT_REACHED');
    }
  }

  /** 断られたら、断った数に入れて、代わりの案を付けて返す */
  private async explainRefusal<T>(
    store: GuestStore,
    settings: Parameters<typeof receptionOf>[1],
    party: Party,
    caller: GuestCaller,
    work: () => Promise<T>,
  ): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof GuestRefusal)) throw error;
      if (UNEXPLAINED.has(error.reason)) throw error;
      const { serviceDate, minute } = this.timeOf(
        store,
        settings,
        party.startMs,
      );
      const alternatives = await this.alternativesFor(store, party, {
        date: serviceDate,
        minute,
      });
      await this.declined.record(caller.visitor, {
        storeId: store.storeId,
        serviceDate,
        minute,
        partySize: party.partySize,
        source: this.sourceOf(caller, {}),
        reason: error.reason,
        alternatives,
      });
      throw new GuestRefusal(error.reason, { alternatives });
    }
  }

  private async alternativesFor(
    store: GuestStore,
    { partySize, childCount, seatTypeId, courses }: Party,
    at: { date: string; minute: number },
  ): Promise<GuestAlternatives | null> {
    const found = await this.availability.slots(store, {
      ...at,
      partySize,
      childCount,
      seatTypeId,
      courses,
    });
    return found.alternatives;
  }

  // ---- 小さな部品 ----

  private async openHold(token: string) {
    const { db } = this.transaction;
    const row = await openByToken(db, token);
    if (statusOf(row) !== 'hold') throw conflict('HOLD_EXPIRED');
    return { row, store: await this.stores.ofReservation(db, row.store_id) };
  }

  private async toHold(
    row: GuestReservationRow,
    store: GuestStore,
    caller: GuestCaller,
  ): Promise<GuestHold> {
    const [settings, terms] = await Promise.all([
      this.availability.settingsOf(store),
      this.termsOf(row, store, caller),
    ]);
    return {
      id: row.id,
      token: manageTokenOf(row.id),
      startMs: row.start_at.getTime(),
      endMs: row.end_at.getTime(),
      partySize: row.party_size,
      expiresMs: row.hold_expires_at?.getTime() ?? Date.now(),
      confirmMode: settings.webConfirmMode,
      terms,
    };
  }

  private termsOf(
    row: GuestReservationRow,
    store: GuestStore,
    caller: GuestCaller,
  ): Promise<GuestTerms | null> {
    return this.payments.termsFor({
      storeId: store.storeId,
      startMs: row.start_at.getTime(),
      serviceDate: serviceDateText(row.service_date),
      partySize: row.party_size,
      courses: row.reservation_courses.map((line) => ({
        courseId: line.course_id,
        quantity: line.quantity,
        unitAmount: line.unit_amount === null ? null : Number(line.unit_amount),
        currency: line.currency,
      })),
      locale: caller.language,
    });
  }

  private timeOf(
    store: GuestStore,
    settings: { dayEndHour: number },
    startMs: number,
  ) {
    return toServiceTime(
      new Date(startMs),
      store.timeZone,
      settings.dayEndHour,
    );
  }

  private sourceOf(
    caller: GuestCaller,
    input: { isFromStoreSite?: boolean },
  ): ReservationSource {
    return (
      caller.source ?? (input.isFromStoreSite ? 'store_site' : 'store_page')
    );
  }

  /** どこから来たか。店の外から届く値なので、本当にあるものだけを残す（無ければ黙って捨てる） */
  private async originOf(store: GuestStore, input: HoldInput) {
    const { db } = this.transaction;
    const { entryCode, sourceDishMediaId, referredFromStoreId } = input;
    const [link, media, sisters] = await Promise.all([
      entryCode
        ? db.entry_links.findUnique({ where: { code: entryCode } })
        : null,
      sourceDishMediaId
        ? db.dish_media.findUnique({
            where: { id: sourceDishMediaId },
            select: { id: true },
          })
        : null,
      referredFromStoreId ? this.stores.sisters(store.storeId) : null,
    ]);
    const isOwnLink = link?.is_active && link.store_id === store.storeId;
    return {
      entryLinkId: isOwnLink ? link.id : null,
      sourceDishMediaId: media?.id ?? null,
      referredFromStoreId:
        sisters?.find((sister) => sister.storeId === referredFromStoreId)
          ?.storeId ?? null,
    };
  }
}

const visitorKey = (caller: GuestCaller) => `web:${caller.visitor}:`;
const needsAgreement = (
  terms: GuestTerms,
  agreedPolicyId: string | null | undefined,
) => terms.kind !== 'none' && terms.policyId !== agreedPolicyId;

/** 別の時刻を案内しても意味が無い断り。断った数にも入れない */
const UNEXPLAINED: ReadonlySet<string> = new Set([
  'not_found',
  'invalid_input',
  'invalid_transition',
  'already_exists',
  'not_editable',
]);
