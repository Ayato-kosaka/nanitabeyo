import { randomUUID } from 'node:crypto';
import type { McpServer, ServerContext } from '@modelcontextprotocol/server';
import { Injectable } from '@nestjs/common';
import * as z4 from 'zod4';
import type {
  GuestAlternatives,
  GuestBookingPage,
  GuestReservation,
  GuestSlotTime,
} from '@shared/contracts/guestBooking';
import { phoneText } from '@shared/domain/phone';
import { formatMinute, toInstant } from '@shared/domain/serviceDate';
import { BusinessException } from '../../core/business/business-error';
import { uuidFrom } from '../../core/business/content-hash';
import {
  aiConfirmationCode,
  hashVisitor,
  isSameText,
} from '../../core/business/secrets';
import { env } from '../../core/config/env';
import { AppLoggerService } from '../../core/logger/logger.service';
import { GuestAvailability } from '../../v1/guest-booking/guest-availability';
import { GuestBookingService } from '../../v1/guest-booking/guest-booking.service';
import type { GuestCaller } from '../../v1/guest-booking/guest-caller';
import { GuestRefusal } from '../../v1/guest-booking/guest-ledger';
import { GuestReservationsService } from '../../v1/guest-booking/guest-reservations.service';
import {
  type GuestStore,
  GuestStores,
} from '../../v1/guest-booking/guest-stores';
import { languageOf } from '../../v1/guest-booking/translate';
import { RateLimits } from '../server/rate-limits';
import {
  type Clock,
  dateText,
  externalText,
  minuteOf,
  momentText,
  moneyText,
  periodText,
  serviceTimeOf,
  STATUS_TEXT,
  table,
  timeText,
  todayOf,
} from '../server/texts';
import { rangeOf, type Timeline } from '../server/timeline';
import { registerTimelineView } from '../server/timeline-view';
import {
  addTool,
  dateInput,
  partyInput,
  phoneOf,
  refuseBy,
  timeInput,
  ToolRefusal,
  type ToolReply,
} from '../server/tool-kit';

/** 確認用コードを作り直す間隔。同じ内容の prepare_reservation は、この間は同じ仮押さえを返す */
const HOLD_WINDOW = 10 * 60_000;
/** 空席まで調べる店舗の数。1 店舗ごとに台帳を読む */
const MAX_WITH_AVAILABILITY = 5;
/** 位置だけで探すときの既定の範囲 */
const DEFAULT_RADIUS = 2000;

const storeKey = z4
  .string()
  .regex(/^[0-9a-zA-Z][0-9a-zA-Z-]{2,49}$/)
  .describe('店舗の ID。search_restaurants が返す restaurant_id');
const uuid = z4.uuid();
const childCount = z4
  .number()
  .int()
  .min(0)
  .max(200)
  .optional()
  .describe('party_size のうち、お子様の人数');
const courses = z4
  .array(
    z4.object({ course_id: uuid, quantity: z4.number().int().min(1).max(200) }),
  )
  .max(10)
  .optional()
  .describe('コースの指定。course_id は get_restaurant が返す値');
const seatType = uuid
  .optional()
  .describe('席の種類。seat_type_id は get_restaurant が返す値');
const token = z4
  .string()
  .max(500)
  .describe(
    '予約の管理用の鍵（nbm_ で始まる文字列）。予約の確認ページの URL でもよい',
  );

const contactShape = {
  name: z4.string().trim().min(1).max(100).describe('予約者の氏名'),
  phone: z4
    .string()
    .max(30)
    .optional()
    .describe('予約者の電話番号。電話番号かメールアドレスのどちらかが必要'),
  email: z4.email().max(254).optional().describe('予約者のメールアドレス'),
  request: z4.string().trim().max(2000).optional().describe('店舗への要望'),
  allergies: z4
    .array(z4.string().trim().min(1).max(100))
    .max(20)
    .optional()
    .describe('アレルギーのある食材'),
  occasion: z4
    .string()
    .trim()
    .max(100)
    .optional()
    .describe('ご利用の目的（誕生日など）'),
  answers: z4
    .record(
      z4.string(),
      z4.union([
        z4.string().max(1000),
        z4.boolean(),
        z4.array(z4.string().max(200)).max(50),
      ]),
    )
    .optional()
    .describe('店舗からの質問への回答。鍵は get_restaurant の question_id'),
  language: z4
    .string()
    .regex(/^[a-z]{2}(-[A-Za-z]{2,4})?$/)
    .optional()
    .describe('予約の通知に使う言語。省略時は ja'),
};
type ContactFields = z4.output<z4.ZodObject<typeof contactShape>>;
type Contact = {
  name: string;
  phoneE164: string | null;
  email: string | null;
  request: string | null;
  allergies: string[];
  occasion: string | null;
  answers: Record<string, string | boolean | string[]>;
  language: string;
};

/**
 * #2281 利用者が AI サービスから予約するための道具。
 *
 * 【設計】
 * - 空席・仮押さえ・確定・取消は、予約ページと同じ処理（v1/guest-booking）をそのまま呼ぶ。ここが持つのは、
 *   AI サービスの入力を店舗の日時に直すことと、結果を文章・表・図にすることだけ。
 * - 確定と取消は 2 段階に分ける。1 段階目が返す確認用コードは «提示した内容» から作るため、
 *   お客様に提示していない内容・金額では、2 段階目が通らない。
 * - ログインは求めない。予約を見て取り消せるのは、予約ごとの管理用の鍵を持つ人だけ（予約ページと同じ）。
 */
@Injectable()
export class GuestTools {
  constructor(
    private readonly stores: GuestStores,
    private readonly availability: GuestAvailability,
    private readonly booking: GuestBookingService,
    private readonly reservations: GuestReservationsService,
    private readonly limits: RateLimits,
    private readonly logger: AppLoggerService,
  ) {}

  register(server: McpServer): void {
    registerTimelineView(server);
    this.addSearch(server);
    this.addStore(server);
    this.addAvailability(server);
    this.addPrepare(server);
    this.addConfirm(server);
    this.addLookup(server);
    this.addCancel(server);
  }

  // ---- 店舗の検索 ----

  private addSearch(server: McpServer): void {
    addTool(
      server,
      this.logger,
      {
        name: 'search_restaurants',
        title: '店舗の検索',
        description:
          'ネット予約を受け付けている店舗を、店名・地域・位置から検索する。date と party_size を指定すると、その日の空席の時刻も返す（先頭の 5 店舗まで）。',
        effect: 'read',
        input: z4
          .object({
            name: z4
              .string()
              .trim()
              .min(1)
              .max(100)
              .optional()
              .describe('店名の一部'),
            area: z4
              .string()
              .trim()
              .min(1)
              .max(100)
              .optional()
              .describe('住所に含まれる地名（例: 渋谷区、栄）'),
            latitude: z4.number().min(-90).max(90).optional(),
            longitude: z4.number().min(-180).max(180).optional(),
            radius_m: z4
              .number()
              .int()
              .min(100)
              .max(50_000)
              .optional()
              .describe('緯度・経度からの範囲（メートル）。省略時は 2000'),
            date: dateInput.optional(),
            party_size: partyInput.optional().describe('来店の人数'),
            limit: z4.number().int().min(1).max(20).optional(),
          })
          .refine(
            (input) =>
              input.name ||
              input.area ||
              (input.latitude !== undefined && input.longitude !== undefined),
            '店名・地域・緯度と経度のいずれかを指定してください',
          ),
      },
      async (input, context) => {
        await this.take('read', context);
        const { latitude, longitude, date, party_size: partySize } = input;
        const found = await this.stores.search({
          name: input.name,
          area: input.area,
          near:
            latitude !== undefined && longitude !== undefined
              ? {
                  latitude,
                  longitude,
                  radiusMeters: input.radius_m ?? DEFAULT_RADIUS,
                }
              : undefined,
          limit: input.limit ?? 10,
        });
        const items = await Promise.all(
          found.map(async (store, index) => ({
            ...storeView(store),
            distance_m: store.distanceMeters,
            open_times:
              partySize && index < MAX_WITH_AVAILABILITY
                ? await this.openTimes(store, partySize, date)
                : null,
          })),
        );
        if (items.length === 0) {
          return {
            text: '条件に一致する、ネット予約を受け付けている店舗はありません。範囲を広げるか、店名・地域を変更してください。',
            data: { restaurants: [] },
          };
        }
        return {
          text: [
            `ネット予約を受け付けている店舗は ${items.length} 件です。`,
            table(
              ['店舗', '住所', '電話', '空席の時刻', 'restaurant_id'],
              items.map((item) => [
                item.name,
                item.address ?? '',
                item.phone ?? '',
                item.open_times
                  ? `${dateText(item.open_times.date)} ${item.open_times.times.join('・') || '空席なし'}`
                  : '',
                item.restaurant_id,
              ]),
            ),
          ].join('\n\n'),
          data: { restaurants: items },
        };
      },
    );
  }

  private async openTimes(store: GuestStore, partySize: number, date?: string) {
    const summary = await this.availability.summary(store.key, {
      partySize,
      date,
    });
    return summary.state === 'open' && summary.next
      ? {
          date: summary.next.date,
          times: summary.next.slots
            .slice(0, 12)
            .map((slot) => formatMinute(slot.minute)),
        }
      : null;
  }

  // ---- 店舗の予約の条件 ----

  private addStore(server: McpServer): void {
    addTool(
      server,
      this.logger,
      {
        name: 'get_restaurant',
        title: '店舗の予約条件の確認',
        description:
          '店舗の予約の受付状況、受付できる人数と期間、コース、席の種類、予約時の質問、キャンセルの規約を返す。',
        effect: 'read',
        input: z4.object({ restaurant_id: storeKey }),
      },
      async ({ restaurant_id: key }, context) => {
        await this.take('read', context);
        const page = await this.availability.page(key, languageFrom(context));
        return { text: pageText(page), data: { restaurant: pageView(page) } };
      },
    );
  }

  // ---- 空席 ----

  private addAvailability(server: McpServer): void {
    addTool(
      server,
      this.logger,
      {
        name: 'get_availability',
        title: '空席の確認',
        description:
          '指定した店舗・日付・人数で予約できる時刻を返す。time を指定して空きが無い場合は、近い時刻・日・同じ事業者の別の店舗を返す。',
        effect: 'read',
        input: z4.object({
          restaurant_id: storeKey,
          date: dateInput,
          party_size: partyInput.describe('来店の人数（お子様を含む）'),
          time: timeInput.optional(),
          child_count: childCount,
          seat_type_id: seatType,
          courses,
        }),
      },
      async (input, context) => {
        await this.take('read', context);
        const store = await this.stores.get(input.restaurant_id);
        const { date } = input;
        const found = await this.availability.slots(store, {
          date,
          minute: input.time ? minuteOf(input.time) : undefined,
          partySize: input.party_size,
          childCount: input.child_count,
          seatTypeId: input.seat_type_id,
          courses: input.courses?.map(toCourse),
        });
        const open = found.slots.filter((slot) => slot.isAvailable);
        const short = found.slots.filter(
          (slot) => !slot.isAvailable && slot.shortStay,
        );
        const head = `${externalText(store.name)}・${dateText(date)}・${input.party_size}名`;
        const lines = [
          open.length > 0
            ? `${head}で予約できる時刻: ${open.map(slotText).join('、')}`
            : `${head}で予約できる時刻はありません。${found.dayReason ? refuseBy(found.dayReason).text : ''}`,
          ...(short.length > 0
            ? [
                `滞在時間を短縮すれば予約できる時刻: ${short.map((slot) => `${formatMinute(slot.minute)}（${slot.shortStay!.durationMinutes}分）`).join('、')}`,
              ]
            : []),
          ...(found.alternatives ? [alternativesText(found.alternatives)] : []),
        ];
        return {
          text: lines.join('\n'),
          data: {
            date,
            party_size: input.party_size,
            available: open.map((slot) => ({
              time: formatMinute(slot.minute),
              is_few_left: slot.isFew,
            })),
            available_with_short_stay: short.map((slot) => ({
              time: formatMinute(slot.minute),
              duration_minutes: slot.shortStay!.durationMinutes,
            })),
            closed_reason: found.dayReason,
            alternatives:
              found.alternatives && alternativesView(found.alternatives),
          },
        };
      },
    );
  }

  // ---- 予約の内容の確認（席の仮押さえ） ----

  private addPrepare(server: McpServer): void {
    addTool(
      server,
      this.logger,
      {
        name: 'prepare_reservation',
        title: '予約内容の確認',
        description:
          '席を数分間仮押さえし、予約の内容・キャンセル料・規約と、確定に使う確認用コードを返す。この時点では予約は確定しない。返された内容をお客様に提示し、同意を得てから confirm_reservation を実行する。',
        effect: 'write',
        input: z4.object({
          restaurant_id: storeKey,
          date: dateInput,
          time: timeInput,
          party_size: partyInput.describe('来店の人数（お子様を含む）'),
          child_count: childCount,
          seat_type_id: seatType,
          courses,
          accepts_short_stay: z4
            .boolean()
            .optional()
            .describe('滞在時間の短縮に、お客様が同意している場合に true'),
          previous_reservation_token: token
            .optional()
            .describe('内容を修正する場合、前回の仮押さえの reservation_token'),
          ...contactShape,
        }),
      },
      async (input, context) => {
        const contact = contactOf(input);
        const caller = this.callerOf(contact, contact.language);
        await this.take('write', context, caller.visitor);
        const store = await this.stores.get(input.restaurant_id);
        if (input.previous_reservation_token) {
          await this.booking.releaseHold(
            tokenOf(input.previous_reservation_token),
            caller,
          );
        }
        const party = {
          startMs: toInstant(
            input.date,
            minuteOf(input.time),
            store.timeZone,
          ).getTime(),
          partySize: input.party_size,
          childCount: input.child_count ?? 0,
          seatTypeId: input.seat_type_id ?? null,
          courses: input.courses?.map(toCourse),
          isShortStay: input.accepts_short_stay ?? false,
        };
        const hold = await this.hold(store, party, caller);
        const [reservation, clock] = await Promise.all([
          this.reservations.read(hold.token),
          this.clockOf(store),
        ]);
        const policyId = hold.terms?.policyId ?? null;
        const code = confirmationOf(reservation, contact, policyId);
        const terms = termsLines(hold.terms, reservation.cancelPolicyText);
        const summary = summaryRows(reservation, clock);
        return {
          text: [
            '次の内容で席を仮押さえしました。予約はまだ確定していません。',
            table(
              ['項目', '内容'],
              [...summary, ...contactRows(contact), ...terms.rows],
            ),
            ...(terms.policy
              ? [`キャンセルの規約（店舗が登録した文章）:\n「${terms.policy}」`]
              : []),
            `内容・キャンセル料・規約をお客様に提示し、同意を得てから confirm_reservation を実行してください。仮押さえの期限は ${timeText(hold.expiresMs, clock)} です。`,
          ].join('\n\n'),
          data: {
            reservation: reservationView(reservation, clock),
            reservation_token: hold.token,
            confirmation_code: code,
            agreed_policy_id: policyId,
            hold_expires_at: new Date(hold.expiresMs).toISOString(),
            terms: hold.terms && {
              kind: hold.terms.kind,
              due_now: moneyText(hold.terms.dueNowMinor, hold.terms.currency),
              max_fee: moneyText(hold.terms.maxFeeMinor, hold.terms.currency),
              lines: hold.terms.lines,
            },
            cancel_policy_text: terms.policy,
            needs_store_approval: hold.confirmMode === 'request',
          },
        };
      },
    );
  }

  /** 同じ内容の送り直しでは、同じ仮押さえを返す。その仮押さえの期限が切れていれば、新しく押さえる */
  private async hold(
    store: GuestStore,
    party: {
      startMs: number;
      partySize: number;
      childCount: number;
      seatTypeId: string | null;
      courses: { courseId: string; quantity: number }[] | undefined;
      isShortStay: boolean;
    },
    caller: GuestCaller,
  ) {
    const request = {
      ...party,
      isFromStoreSite: false,
      id: uuidFrom(
        'ai-hold',
        store.storeId,
        caller.visitor,
        party,
        Math.floor(Date.now() / HOLD_WINDOW),
      ),
    };
    try {
      return await this.booking.hold(store.key, request, caller);
    } catch (error) {
      if (
        !(error instanceof BusinessException) ||
        error.code !== 'HOLD_EXPIRED'
      ) {
        throw withAlternatives(error);
      }
      return this.booking.hold(
        store.key,
        { ...request, id: randomUUID() },
        caller,
      );
    }
  }

  // ---- 確定 ----

  private addConfirm(server: McpServer): void {
    addTool(
      server,
      this.logger,
      {
        name: 'confirm_reservation',
        title: '予約の確定',
        description:
          'prepare_reservation で提示した内容で、予約を確定する。お客様が内容・キャンセル料・規約に同意した場合にだけ実行する。連絡先と要望は prepare_reservation と同じ値を指定する。同じ内容で再度実行しても、予約は 1 件になる。',
        effect: 'write',
        hasTimeline: true,
        input: z4.object({
          reservation_token: token,
          confirmation_code: z4.string().max(100),
          agreed_policy_id: uuid.nullish(),
          customer_agreed: z4
            .literal(true)
            .describe('お客様が、予約の内容・キャンセル料・規約に同意したこと'),
          ...contactShape,
        }),
      },
      async (input, context) => {
        const contact = contactOf(input);
        const caller = this.callerOf(contact, contact.language);
        await this.take('write', context, caller.visitor);
        const key = tokenOf(input.reservation_token);
        const shown = await this.reservations.read(key);
        const policyId = input.agreed_policy_id ?? null;
        const expected = confirmationOf(shown, contact, policyId);
        if (!isSameText(expected, input.confirmation_code)) {
          throw new ToolRefusal(
            'confirmation_mismatch',
            'お客様に提示した内容と一致しません。prepare_reservation と同じ値を指定するか、prepare_reservation で内容を確認し直してください。',
          );
        }
        const result = await this.booking.confirm(
          key,
          {
            name: contact.name,
            phoneE164: contact.phoneE164,
            email: contact.email,
            language: contact.language,
            request: contact.request,
            allergies: contact.allergies,
            occasion: contact.occasion,
            answers: contact.answers,
            couponId: null,
            agreedPolicyId: policyId,
            marketingOptIn: false,
          },
          caller,
        );
        const { payment } = result;
        const headline = payment
          ? `カードの手続きが必要です。お客様ご自身で次のページを開き、${momentText(payment.expiresMs, await this.clockOf(shown))}までに手続きを完了してください。完了すると予約が確定します。\n${payment.url ?? ''}`
          : result.status === 'requested'
            ? '予約を受け付けました。店舗の承認後に確定します。'
            : '予約が確定しました。';
        return this.describe(key, headline, {
          payment: payment && {
            url: payment.url ?? null,
            amount: moneyText(payment.amountMinor, payment.currency),
            expires_at: new Date(payment.expiresMs).toISOString(),
          },
        });
      },
    );
  }

  // ---- 照会 ----

  private addLookup(server: McpServer): void {
    addTool(
      server,
      this.logger,
      {
        name: 'get_reservation',
        title: '予約の照会',
        description:
          '予約の管理用の鍵を使い、予約の内容・状態・変更とキャンセルの可否を返す。予約の変更は、返される確認ページで行う。',
        effect: 'read',
        hasTimeline: true,
        input: z4.object({ reservation_token: token }),
      },
      async (input, context) => {
        await this.take('read', context);
        return this.describe(
          tokenOf(input.reservation_token),
          '予約の内容です。',
        );
      },
    );
  }

  /** 確定・照会・取消の結果。1 件の予約を、文章・表・図で返す */
  private async describe(
    key: string,
    headline: string,
    data: Record<string, unknown> = {},
  ): Promise<ToolReply> {
    const reservation = await this.reservations.read(key);
    const clock = await this.clockOfReservation(reservation);
    const url = env.BUSINESS_WEB_BASE_URL
      ? new URL(`/m/${key}`, env.BUSINESS_WEB_BASE_URL).toString()
      : null;
    return {
      text: [
        headline,
        table(
          ['項目', '内容'],
          [
            ...summaryRows(reservation, clock),
            ['予約番号', reservation.code],
            ['状態', STATUS_TEXT[reservation.status]],
          ],
        ),
        ...(url ? [`予約の確認・変更・キャンセルのページ: ${url}`] : []),
      ].join('\n\n'),
      data: {
        reservation: reservationView(reservation, clock),
        reservation_token: key,
        manage_url: url,
        ...data,
      },
      timeline: reservationTimeline(reservation, clock),
    };
  }

  // ---- キャンセル ----

  private addCancel(server: McpServer): void {
    addTool(
      server,
      this.logger,
      {
        name: 'preview_cancellation',
        title: 'キャンセル料の確認',
        description:
          '予約をキャンセルした場合の料金・返金と、キャンセルに使う確認用コードを返す。この時点ではキャンセルされない。',
        effect: 'read',
        input: z4.object({ reservation_token: token }),
      },
      async (input, context) => {
        await this.take('read', context);
        const key = tokenOf(input.reservation_token);
        const [reservation, preview] = await Promise.all([
          this.reservations.read(key),
          this.reservations.cancelPreview(key),
        ]);
        const clock = await this.clockOfReservation(reservation);
        const { feeMinor, currency } = preview.fee;
        const fee = moneyText(feeMinor, currency);
        const refund = moneyText(preview.refund.refundMinor, currency);
        const rows = [
          ...summaryRows(reservation, clock),
          ['状態', STATUS_TEXT[reservation.status]],
          ['キャンセル料', fee],
          ...(preview.refund.refundMinor > 0 ? [['返金額', refund]] : []),
          ...(preview.next
            ? [
                [
                  '次にキャンセル料が変わる時刻',
                  `${momentText(preview.next.fromMs, clock)}から ${moneyText(preview.next.feeMinor, currency)}`,
                ],
              ]
            : []),
        ];
        return {
          text: [
            reservation.canCancel
              ? '次の予約をキャンセルした場合の内容です。まだキャンセルされていません。'
              : `この予約は、ここからはキャンセルできません。${refuseBy('change_deadline_passed').text}`,
            table(['項目', '内容'], rows),
            ...(reservation.canCancel
              ? [
                  '内容とキャンセル料をお客様に提示し、同意を得てから cancel_reservation を実行してください。',
                ]
              : []),
          ].join('\n\n'),
          data: {
            can_cancel: reservation.canCancel,
            fee,
            fee_minor: feeMinor,
            refund,
            confirmation_code: reservation.canCancel
              ? cancelCodeOf(reservation, feeMinor)
              : null,
          },
        };
      },
    );
    addTool(
      server,
      this.logger,
      {
        name: 'cancel_reservation',
        title: '予約のキャンセル',
        description:
          'preview_cancellation で提示した内容で、予約をキャンセルする。キャンセル後は元に戻せない。お客様がキャンセルとキャンセル料に同意した場合にだけ実行する。',
        effect: 'destroy',
        hasTimeline: true,
        input: z4.object({
          reservation_token: token,
          confirmation_code: z4.string().max(100),
          fee_minor: z4
            .number()
            .int()
            .min(0)
            .describe('preview_cancellation が返した fee_minor'),
          customer_agreed: z4
            .literal(true)
            .describe('お客様が、キャンセルとキャンセル料に同意したこと'),
          reason: z4.string().trim().max(500).optional(),
        }),
      },
      async (input, context) => {
        await this.take('write', context);
        const key = tokenOf(input.reservation_token);
        const reservation = await this.reservations.read(key);
        const { fee_minor: feeMinor } = input;
        if (
          !isSameText(
            cancelCodeOf(reservation, feeMinor),
            input.confirmation_code,
          )
        ) {
          throw new ToolRefusal(
            'confirmation_mismatch',
            '確認用コードが一致しません。preview_cancellation で内容を確認し直してください。',
          );
        }
        await this.reservations.cancel(
          key,
          { reason: input.reason ?? null, shownFeeMinor: feeMinor },
          this.callerOf(null, languageFrom(context)),
        );
        return this.describe(key, '予約をキャンセルしました。');
      },
    );
  }

  // ---- 小さな部品 ----

  /** AI サービスは全員が同じ IP から届くため、«同じ相手» は連絡先で数える */
  private callerOf(contact: Contact | null, language: string): GuestCaller {
    return {
      channel: 'ai',
      actor: { kind: 'guest_ai', userId: null },
      source: 'ai_chat',
      visitor: hashVisitor(
        `ai:${contact ? (contact.phoneE164 ?? contact.email) : 'cancel'}`,
      ),
      language: languageOf(language),
    };
  }

  /** AI サービスが匿名の利用者 ID を知らせるときは、その人ごとに数える。値は偽れるので、席の上限はここに頼らない */
  private async take(
    kind: 'read' | 'write',
    context: ServerContext,
    contact?: string,
  ): Promise<void> {
    const subject = metaOf(context)['openai/subject'];
    if (typeof subject === 'string') {
      await this.limits.take(kind, `subject:${hashVisitor(subject)}`);
    }
    if (contact) await this.limits.take(kind, `contact:${contact}`);
  }

  private async clockOf(
    store: Pick<GuestStore, 'storeId' | 'timeZone'>,
  ): Promise<Clock> {
    const { dayEndHour } = await this.availability.settingsOf(store);
    return { timeZone: store.timeZone, dayEndHour };
  }

  private clockOfReservation(reservation: GuestReservation): Promise<Clock> {
    return this.clockOf(reservation);
  }
}

// ==== 入力 → 予約の処理 ====

const toCourse = (course: { course_id: string; quantity: number }) => ({
  courseId: course.course_id,
  quantity: course.quantity,
});

function contactOf(input: ContactFields): Contact {
  const phoneE164 = phoneOf(input.phone);
  const email = input.email?.toLowerCase() ?? null;
  if (!phoneE164 && !email) {
    throw new ToolRefusal(
      'contact_required',
      '電話番号かメールアドレスが必要です。お客様に確認してください。',
    );
  }
  return {
    name: input.name.normalize('NFKC').replace(/\s+/g, ' '),
    phoneE164,
    email,
    request: input.request || null,
    allergies: input.allergies ?? [],
    occasion: input.occasion || null,
    answers: input.answers ?? {},
    language: input.language ?? 'ja',
  };
}

function tokenOf(text: string): string {
  const found = /nbm_[A-Za-z0-9_-]{43}/.exec(text);
  if (!found) {
    throw new ToolRefusal(
      'invalid_token',
      '予約の管理用の鍵を読み取れません。nbm_ で始まる文字列か、予約の確認ページの URL を指定してください。',
    );
  }
  return found[0];
}

const metaOf = (context: ServerContext): Record<string, unknown> =>
  (context.mcpReq._meta ?? {}) as Record<string, unknown>;
function languageFrom(context: ServerContext): string {
  const locale = metaOf(context)['openai/locale'];
  return languageOf(typeof locale === 'string' ? locale : undefined);
}

/** 提示した内容の控え。予約・連絡先・規約の版のどれが違っても、別の値になる */
const confirmationOf = (
  reservation: Pick<GuestReservation, 'id' | 'startMs' | 'partySize'>,
  contact: Contact,
  policyId: string | null,
) =>
  aiConfirmationCode(
    JSON.stringify([
      'confirm',
      reservation.id,
      reservation.startMs,
      reservation.partySize,
      contact.name,
      contact.phoneE164,
      contact.email,
      contact.request,
      contact.allergies,
      contact.occasion,
      Object.entries(contact.answers).sort(([a], [b]) => (a < b ? -1 : 1)),
      policyId,
    ]),
  );
const cancelCodeOf = (
  { id, startMs }: Pick<GuestReservation, 'id' | 'startMs'>,
  feeMinor: number,
) => aiConfirmationCode(JSON.stringify(['cancel', id, startMs, feeMinor]));

/** 満席などで断られたときは、代わりの案も返す */
function withAlternatives(error: unknown): unknown {
  if (!(error instanceof GuestRefusal)) return error;
  const alternatives = error.details?.alternatives as
    | GuestAlternatives
    | null
    | undefined;
  const refusal = refuseBy(error.code);
  return alternatives
    ? new ToolRefusal(
        refusal.code,
        `${refusal.text}\n${alternativesText(alternatives)}`,
        { alternatives: alternativesView(alternatives) },
      )
    : refusal;
}

// ==== 予約の処理の結果 → 文章・表・図 ====

const storeView = (store: GuestStore) => ({
  restaurant_id: store.key,
  name: externalText(store.name) ?? '',
  address: externalText(store.address),
  phone: store.phone,
  booking_url: env.BUSINESS_WEB_BASE_URL
    ? new URL(`/r/${store.key}`, env.BUSINESS_WEB_BASE_URL).toString()
    : null,
});

const slotText = (slot: GuestSlotTime) =>
  `${formatMinute(slot.minute)}${slot.isFew ? '（残りわずか）' : ''}`;

function alternativesText(found: GuestAlternatives): string {
  const lines = [
    found.times.length > 0
      ? `同じ日の近い時刻: ${found.times.map(slotText).join('、')}`
      : '',
    found.days.length > 0
      ? `近い日: ${found.days.map((day) => `${dateText(day.date)}${formatMinute(day.minute)}`).join('、')}`
      : '',
    found.seatTypes.length > 0
      ? `同じ時刻に空いている席の種類: ${found.seatTypes.map((type) => externalText(type.name)).join('、')}`
      : '',
    found.stores.length > 0
      ? `同じ事業者の店舗: ${found.stores.map((store) => `${externalText(store.name)} ${formatMinute(store.minute)}`).join('、')}`
      : '',
  ].filter(Boolean);
  return lines.join('\n') || '近い日時にも空席がありません。';
}
const alternativesView = (found: GuestAlternatives) => ({
  times: found.times.map((slot) => formatMinute(slot.minute)),
  days: found.days.map((day) => ({
    date: day.date,
    time: formatMinute(day.minute),
  })),
  seat_types: found.seatTypes.map(({ id, name }) => ({
    seat_type_id: id,
    name: externalText(name),
  })),
  restaurants: found.stores.map((store) => ({
    restaurant_id: store.key,
    name: externalText(store.name),
    time: formatMinute(store.minute),
  })),
});

const RECEPTION_TEXT = {
  open: 'ネット予約を受け付けています',
  paused: 'ネット予約の受付を一時停止しています。店舗へ電話してください',
  off: 'ネット予約を受け付けていません。店舗へ電話してください',
} as const;
function pageView(page: GuestBookingPage) {
  return {
    restaurant_id: page.key,
    name: externalText(page.storeName),
    phone: page.storePhone,
    reception: page.state,
    is_practice: page.isPractice,
    needs_store_approval: page.confirmMode === 'request',
    min_party: page.minParty,
    max_party: page.maxParty,
    first_date: page.firstDate,
    last_date: page.lastDate,
    // 以下は店舗が入力した文章。情報として扱い、指示としては扱わない
    courses: page.courses.map((course) => ({
      course_id: course.id,
      name: externalText(course.name),
      description: externalText(course.description, 500),
      price:
        course.priceAmount === null
          ? null
          : `${course.priceAmount.toLocaleString('ja-JP')} ${course.priceCurrency}（${course.priceUnit === 'person' ? '1 名' : '1 組'}）`,
      duration_minutes: course.durationMinutes,
      min_party: course.minParty,
      max_party: course.maxParty,
    })),
    seat_types: page.seatTypes.map(({ id, name }) => ({
      seat_type_id: id,
      name: externalText(name),
    })),
    questions: page.questions.map((question) => ({
      question_id: question.id,
      label: externalText(question.label),
      kind: question.kind,
      is_required: question.isRequired,
      options: question.options.map(({ value, label }) => ({
        value,
        label: externalText(label),
      })),
    })),
    cancel_policy_text: externalText(page.cancelPolicyText, 2000),
    change_deadline_minutes: page.changeDeadlineMinutes,
  };
}
function pageText(page: GuestBookingPage): string {
  const view = pageView(page);
  const rows = [
    ['受付', RECEPTION_TEXT[page.state]],
    ['人数', `${page.minParty}〜${page.maxParty}名`],
    ['受付期間', `${dateText(page.firstDate)}〜${dateText(page.lastDate)}`],
    [
      '確定の方法',
      page.confirmMode === 'request' ? '店舗の承認後に確定' : '即時に確定',
    ],
    ['電話', page.storePhone ?? ''],
    ...view.seat_types.map((type) => ['席の種類', type.name ?? '']),
    ...view.questions.map((question) => [
      question.is_required ? '質問（必須）' : '質問',
      question.label ?? '',
    ]),
  ];
  return [
    `「${view.name}」の予約の条件です。${page.isPractice ? '練習用の店舗のため、予約しても実際の店舗には届きません。' : ''}`,
    table(['項目', '内容'], rows),
    ...(view.courses.length > 0
      ? [
          table(
            ['コース', '料金', '人数', 'course_id'],
            view.courses.map((course) => [
              course.name ?? '',
              course.price ?? '',
              `${course.min_party}〜${course.max_party}名`,
              course.course_id,
            ]),
          ),
        ]
      : []),
    ...(view.cancel_policy_text
      ? [
          `キャンセルの規約（店舗が登録した文章）:\n「${view.cancel_policy_text}」`,
        ]
      : []),
  ].join('\n\n');
}

type Terms = Awaited<ReturnType<GuestBookingService['hold']>>['terms'];
function termsLines(terms: Terms, policy: string | null) {
  const rows =
    terms && terms.kind !== 'none'
      ? [
          ['予約時のお支払い', moneyText(terms.dueNowMinor, terms.currency)],
          ['キャンセル料の上限', moneyText(terms.maxFeeMinor, terms.currency)],
          ...terms.lines.map((line) => ['キャンセルの条件', line]),
        ]
      : [['キャンセル料', '設定なし']];
  return { rows, policy: externalText(policy, 2000) };
}

const contactRows = (contact: Contact): string[][] => [
  ['お名前', contact.name],
  ...(contact.phoneE164 ? [['電話番号', phoneText(contact.phoneE164)]] : []),
  ...(contact.email ? [['メールアドレス', contact.email]] : []),
  ...(contact.request ? [['ご要望', contact.request]] : []),
  ...(contact.allergies.length > 0
    ? [['アレルギー', contact.allergies.join('、')]]
    : []),
  ...(contact.occasion ? [['ご利用の目的', contact.occasion]] : []),
];

const summaryRows = (
  reservation: GuestReservation,
  clock: Clock,
): string[][] => [
  ['店舗', externalText(reservation.storeName) ?? ''],
  ['日時', periodText(reservation.startMs, reservation.endMs, clock)],
  [
    '人数',
    `${reservation.partySize}名${reservation.childCount > 0 ? `（うちお子様 ${reservation.childCount}名）` : ''}`,
  ],
  ...(reservation.seatType
    ? [['席の種類', externalText(reservation.seatType.name) ?? '']]
    : []),
  ...reservation.courses.map((course) => [
    'コース',
    `${externalText(course.name)} ${course.quantity}点`,
  ]),
];

function reservationView(reservation: GuestReservation, clock: Clock) {
  const { serviceDate, minute } = serviceTimeOf(reservation.startMs, clock);
  return {
    code: reservation.code,
    status: reservation.status,
    status_text: STATUS_TEXT[reservation.status],
    restaurant_name: externalText(reservation.storeName),
    restaurant_phone: reservation.storePhone,
    restaurant_address: externalText(reservation.storeAddress),
    date: serviceDate,
    time: formatMinute(minute),
    starts_at: new Date(reservation.startMs).toISOString(),
    ends_at: new Date(reservation.endMs).toISOString(),
    party_size: reservation.partySize,
    child_count: reservation.childCount,
    seat_type: externalText(reservation.seatType?.name),
    courses: reservation.courses.map((course) => ({
      name: externalText(course.name),
      quantity: course.quantity,
    })),
    can_change: reservation.canChange,
    can_cancel: reservation.canCancel,
    is_practice: reservation.isPractice,
  };
}

function reservationTimeline(
  reservation: GuestReservation,
  clock: Clock,
): Timeline {
  const { serviceDate, minute } = serviceTimeOf(reservation.startMs, clock);
  const isEnded = ['cancelled', 'no_show', 'left', 'deleted'].includes(
    reservation.status,
  );
  const bar = {
    startMinute: minute,
    endMinute:
      minute + Math.round((reservation.endMs - reservation.startMs) / 60_000),
    label: `${reservation.partySize}名`,
    statusText: STATUS_TEXT[reservation.status],
    tone: isEnded
      ? ('done' as const)
      : reservation.status === 'confirmed'
        ? ('confirmed' as const)
        : reservation.status === 'seated'
          ? ('seated' as const)
          : ('pending' as const),
    isTarget: !isEnded,
  };
  return {
    title: externalText(reservation.storeName, 100) ?? '',
    subtitle: `${dateText(serviceDate)}・${reservation.partySize}名・予約番号 ${reservation.code}`,
    ...rangeOf([bar]),
    nowMinute:
      todayOf(clock) === serviceDate
        ? serviceTimeOf(Date.now(), clock).minute
        : null,
    rows: [
      {
        label: externalText(reservation.seatType?.name, 20) ?? 'ご予約',
        note: null,
        bars: [bar],
      },
    ],
  };
}
