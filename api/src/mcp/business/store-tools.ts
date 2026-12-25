import { randomUUID } from 'node:crypto';
import {
  type McpServer,
  requireScopes,
  type ServerContext,
  type StandardSchemaWithJSON,
} from '@modelcontextprotocol/server';
import { Injectable } from '@nestjs/common';
import * as z4 from 'zod4';
import type { ReservationDetail } from '@shared/contracts/booking';
import {
  type Mutation,
  MUTATION_VERSION,
  type MutationOutcome,
} from '@shared/contracts/ledger';
import type { MergeCode } from '@shared/domain/ledger/merge';
import { RESERVATION_STATUSES } from '@shared/domain/reservationStatus';
import type { AiScope } from '@shared/domain/aiAccess';
import type {
  LedgerState,
  ReservationSource,
  Reservation,
} from '@shared/domain/ledger/types';
import { reservationsOfDay } from '@shared/domain/ledger/select';
import { phoneText } from '@shared/domain/phone';
import { formatMinute, toInstant } from '@shared/domain/serviceDate';
import {
  AuditService,
  BusinessTransaction,
  notFound,
  type StoreContext,
} from '../../core/business';
import { uuidFrom } from '../../core/business/content-hash';
import {
  aiConfirmationCode,
  humanCodeFrom,
  isSameText,
} from '../../core/business/secrets';
import { LedgerReader } from '../../core/ledger';
import { AppLoggerService } from '../../core/logger/logger.service';
import { ReservationsService } from '../../v1/business/booking/reservations.service';
import { StoreAvailabilityService } from '../../v1/business/booking/store-availability.service';
import { GuestsService } from '../../v1/business/guests/guests.service';
import { LedgerService } from '../../v1/business/ledger/ledger.service';
import { BookingPayments } from '../../v1/business/payments/booking-payments';
import {
  type Clock,
  dateText,
  daysBetween,
  externalText,
  minuteOf,
  moneyText,
  periodText,
  serviceTimeOf,
  table,
  todayOf,
} from '../server/texts';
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
  type ToolSpec,
} from '../server/tool-kit';
import { OUTCOME_TEXT, REASON_TEXT } from '../server/tool-messages';
import { type StoreSession, StoreSessions } from './store-sessions';
import { stateText, storeTimeline } from './store-timeline';

const MINUTE = 60_000;
/** 同じ内容の登録を «送り直し» とみなす時間 */
const RESEND_WINDOW = 10 * MINUTE;
/** 1 回の返事に入れる予約の数。超えた分は件数だけを知らせる */
const MAX_LISTED = 100;
const MAX_SEARCH_DAYS = 92;

const SOURCE_TEXT: Readonly<Record<ReservationSource, string>> = {
  phone: '電話',
  walk_in: 'ウォークイン',
  store_page: '店舗ページ',
  store_site: '店舗のサイト',
  ai_chat: 'AI（文字）',
  ai_voice: 'AI（電話）',
  site_controller: 'グルメサイト',
  pos: 'レジ',
  staff: '店舗で入力',
  import: '取り込み',
};

const uuid = z4.uuid();
const storeId = uuid
  .optional()
  .describe(
    '店舗の ID。list_stores が返す値。操作できる店舗が 1 つだけの場合は省略できる',
  );
const reservationId = uuid.describe('予約の ID（reservation_id）');
const text = (max: number) => z4.string().trim().min(1).max(max);
const tables = z4
  .array(text(50))
  .min(1)
  .max(20)
  .optional()
  .describe(
    '卓の名前（例: A1）。省略した場合は自動で割り当てる。指定した卓は固定される',
  );
const guestFields = {
  guest_name: text(100).optional().describe('お客様の氏名'),
  guest_phone: z4.string().max(30).optional().describe('お客様の電話番号'),
  guest_email: z4.email().max(254).optional(),
  guest_request: text(2000).optional().describe('お客様からの要望'),
  allergies: z4.array(text(100)).max(20).optional(),
  occasion: text(100).optional().describe('ご利用の目的'),
  staff_note: text(2000).optional().describe('店舗の予約メモ'),
};
type GuestFields = z4.output<z4.ZodObject<typeof guestFields>>;

const STATUS_CHANGES = {
  approve: { type: 'action', action: 'confirm', done: '予約を承認しました。' },
  arrive: { type: 'mark', isOn: true, done: '到着済みにしました。' },
  seat: { type: 'action', action: 'seat', done: '着席中にしました。' },
  pay: { type: 'action', action: 'pay', done: '会計済みにしました。' },
  leave: { type: 'action', action: 'leave', done: '退店済みにしました。' },
  undo_arrive: { type: 'mark', isOn: false, done: '来店前に戻しました。' },
  undo_seat: {
    type: 'action',
    action: 'undo_seat',
    done: '着席を取り消し、来店前に戻しました。',
  },
  undo_pay: {
    type: 'action',
    action: 'undo_pay',
    done: '会計済みを取り消し、着席中に戻しました。',
  },
  undo_leave: {
    type: 'action',
    action: 'undo_leave',
    done: '退店済みを取り消し、着席中に戻しました。',
  },
} as const;
const CLOSINGS = {
  cancel: { action: 'cancel', label: 'キャンセル' },
  no_show: { action: 'no_show', label: '無断キャンセル' },
  decline: { action: 'decline', label: '予約のお断り' },
} as const;
const closing = z4
  .enum(['cancel', 'no_show', 'decline'])
  .describe(
    'cancel: キャンセル / no_show: 無断キャンセル / decline: 承認待ちの予約のお断り',
  );
const requestedBy = z4
  .enum(['guest', 'store'])
  .optional()
  .describe('キャンセルを申し出た側。省略時は guest');

/**
 * #2281 店舗の担当者が AI サービスから予約台帳を操作するための道具。
 *
 * 【設計】
 * - 読み取りも書き込みも、店舗管理画面と同じサービスを呼ぶ。空席・重なり・同時の登録の判定、履歴、お客様への通知は、
 *   画面からの操作と同じ所で行われる。ここが持つのは、卓の名前 → ID などの読み替えと、結果の表示だけ。
 * - 見せる項目は、担当者の権限と接続の範囲で決まる（LedgerReader・GuestsService が伏せる）。
 * - 設定の変更・データの削除・金額の変更の道具は作らない。
 */
@Injectable()
export class StoreTools {
  constructor(
    private readonly sessions: StoreSessions,
    private readonly transaction: BusinessTransaction,
    private readonly reader: LedgerReader,
    private readonly ledger: LedgerService,
    private readonly reservations: ReservationsService,
    private readonly availability: StoreAvailabilityService,
    private readonly guests: GuestsService,
    private readonly payments: BookingPayments,
    private readonly audit: AuditService,
    private readonly logger: AppLoggerService,
  ) {}

  register(server: McpServer): void {
    registerTimelineView(server);
    this.addStores(server);
    this.addSchedule(server);
    this.addAvailability(server);
    this.addSearch(server);
    this.addDetail(server);
    this.addGuests(server);
    this.addCreate(server);
    this.addUpdate(server);
    this.addStatus(server);
    this.addCancel(server);
  }

  /** 接続の範囲に含まれない道具を呼ぶと、必要な範囲を知らせる（AI サービスが追加の同意を求められる） */
  private add<Input extends StandardSchemaWithJSON>(
    server: McpServer,
    { scope, ...spec }: ToolSpec<Input> & { scope?: AiScope },
    run: (
      input: StandardSchemaWithJSON.InferOutput<Input>,
      context: ServerContext,
    ) => Promise<ToolReply>,
  ): void {
    const needed: AiScope =
      scope ??
      (spec.effect === 'read' ? 'reservations:read' : 'reservations:write');
    addTool(
      server,
      this.logger,
      { ...spec, scopeChallenge: requireScopes(needed) },
      run,
    );
  }

  // ---- 店舗 ----

  private addStores(server: McpServer): void {
    this.add(
      server,
      {
        name: 'list_stores',
        title: '店舗の一覧',
        description: 'この接続で操作できる店舗と、店舗ごとに行える操作を返す。',
        effect: 'read',
        input: z4.object({}),
      },
      async (_input, context) => {
        const found = await this.sessions.list(context);
        const names = await this.storeNames(
          found.map(({ store }) => store.storeId),
        );
        const stores = found.map(({ store }) => ({
          store_id: store.storeId,
          name: names.get(store.storeId) ?? '',
          is_practice: store.isDemo,
          can_write: store.permissions.has('reservation:write'),
          can_cancel: store.permissions.has('reservation:cancel'),
          can_read_contact: store.permissions.has('guest:read_contact'),
        }));
        return {
          text:
            stores.length === 0
              ? '操作できる店舗がありません。店舗管理画面の「AI サービスとの接続」を確認してください。'
              : table(
                  ['店舗', '予約の登録・変更', '連絡先の閲覧', 'store_id'],
                  stores.map((store) => [
                    `${store.name}${store.is_practice ? '（練習用）' : ''}`,
                    store.can_write ? '可' : '不可',
                    store.can_read_contact ? '可' : '不可',
                    store.store_id,
                  ]),
                ),
          data: { stores },
        };
      },
    );
  }

  // ---- 当日の一覧 ----

  private addSchedule(server: McpServer): void {
    this.add(
      server,
      {
        name: 'get_day_schedule',
        title: '1 日の予約の一覧',
        description:
          '指定した日の予約を、一覧と、卓ごとの時間帯の図で返す。date を省略すると本日の予約を返す。',
        effect: 'read',
        hasTimeline: true,
        input: z4.object({ store_id: storeId, date: dateInput.optional() }),
      },
      (input, context) =>
        this.sessions.run(
          context,
          input.store_id,
          { permission: 'reservation:read' },
          async ({ store }) => {
            const clock = await this.clockOf(store);
            const state = await this.readDay(
              store,
              input.date ?? todayOf(clock),
            );
            const name = await this.nameOf(store);
            const rows = reservationsOfDay(state).filter(
              (row) => !['deleted', 'hold'].includes(row.status),
            );
            const live = rows.filter(
              (row) => !['cancelled', 'no_show'].includes(row.status),
            );
            const items = rows.slice(0, MAX_LISTED).map((row) => ({
              ...itemOf(row, clock),
              tables: (state.seats[row.id] ?? []).map(
                ({ tableId }) => state.tables[tableId]?.name ?? '',
              ),
            }));
            const covers = live.reduce((sum, row) => sum + row.partySize, 0);
            return {
              text: [
                `「${name}」${dateText(state.serviceDate)}の予約は ${live.length} 件・${covers} 名です。`,
                ...(items.length > 0
                  ? [reservationTable(items, rows.length)]
                  : []),
              ].join('\n\n'),
              data: {
                store_id: store.storeId,
                store_name: name,
                date: state.serviceDate,
                group_count: live.length,
                cover_count: covers,
                reservations: items,
              },
              timeline: storeTimeline(state, name),
            };
          },
        ),
    );
  }

  // ---- 空席 ----

  private addAvailability(server: McpServer): void {
    this.add(
      server,
      {
        name: 'find_store_availability',
        title: '空席の確認',
        description:
          '指定した日付と人数で予約できる時刻を返す。time を指定すると席の種類ごとの空きも返し、空きが無い場合は近い時刻・日を返す。',
        effect: 'read',
        input: z4.object({
          store_id: storeId,
          date: dateInput,
          party_size: partyInput,
          time: timeInput.optional(),
          duration_minutes: z4.number().int().min(15).max(1440).optional(),
          except_reservation_id: uuid
            .optional()
            .describe('日時を変更する予約。この予約の席は空いているものとする'),
        }),
      },
      (input, context) =>
        this.sessions.run(
          context,
          input.store_id,
          { permission: 'reservation:read' },
          async ({ store }) => {
            const found = await this.availability.find(store, {
              date: input.date,
              partySize: input.party_size,
              minute: input.time ? minuteOf(input.time) : undefined,
              durationMinutes: input.duration_minutes,
              exceptReservationId: input.except_reservation_id,
            });
            const open = found.slots
              .filter((slot) => slot.isAvailable)
              .map((slot) => ({
                time: formatMinute(slot.minute),
                remaining_tables: slot.remainingTables,
              }));
            const head = `${dateText(input.date)}・${input.party_size}名`;
            const { alternatives } = found;
            return {
              text: [
                open.length > 0
                  ? `${head}で予約できる時刻（空いている卓の数）: ${open.map((slot) => `${slot.time}（${slot.remaining_tables}卓）`).join('、')}`
                  : `${head}で予約できる時刻はありません。${found.dayReason ? REASON_TEXT[found.dayReason] : ''}`,
                ...(found.seatTypes.length > 0
                  ? [
                      `${input.time}の席の種類: ${found.seatTypes.map((type) => `${externalText(type.name)} ${type.isAvailable ? `${type.remainingTables}卓` : '空きなし'}`).join('、')}`,
                    ]
                  : []),
                ...(alternatives && alternatives.times.length > 0
                  ? [
                      `同じ日の近い時刻: ${alternatives.times.map((slot) => formatMinute(slot.minute)).join('、')}`,
                    ]
                  : []),
                ...(alternatives && alternatives.days.length > 0
                  ? [
                      `近い日: ${alternatives.days.map((day) => `${dateText(day.date)}${formatMinute(day.minute)}`).join('、')}`,
                    ]
                  : []),
              ].join('\n'),
              data: {
                date: input.date,
                party_size: input.party_size,
                available: open,
                closed_reason: found.dayReason,
                seat_types: found.seatTypes.map((type) => ({
                  name: externalText(type.name),
                  is_available: type.isAvailable,
                  remaining_tables: type.remainingTables,
                })),
                alternatives: alternatives && {
                  times: alternatives.times.map((slot) =>
                    formatMinute(slot.minute),
                  ),
                  days: alternatives.days.map((day) => ({
                    date: day.date,
                    time: formatMinute(day.minute),
                  })),
                },
              },
            };
          },
        ),
    );
  }

  // ---- 予約の検索と詳細 ----

  private addSearch(server: McpServer): void {
    this.add(
      server,
      {
        name: 'search_store_reservations',
        title: '予約の検索',
        description:
          '期間・氏名・電話番号の一部・予約番号・状態から予約を検索する。期間は最長 92 日。',
        effect: 'read',
        input: z4
          .object({
            store_id: storeId,
            from: dateInput,
            to: dateInput,
            query: text(100)
              .optional()
              .describe('氏名、電話番号の一部、または予約番号'),
            status: z4.array(z4.enum(RESERVATION_STATUSES)).max(9).optional(),
            only_unassigned: z4
              .boolean()
              .optional()
              .describe('true の場合、卓が未定の予約だけを返す'),
          })
          .refine(
            ({ from, to }) =>
              from <= to &&
              daysBetween(from, to, MAX_SEARCH_DAYS) <= MAX_SEARCH_DAYS,
            '期間は、開始日から 92 日以内で指定してください',
          ),
      },
      (input, context) =>
        this.sessions.run(
          context,
          input.store_id,
          { permission: 'reservation:read' },
          async ({ store }) => {
            const clock = await this.clockOf(store);
            const found = await this.reservations.list(store, {
              from: input.from,
              to: input.to,
              q: input.query,
              status: input.status,
              unassigned: input.only_unassigned || undefined,
              order: 'start_asc',
              limit: MAX_LISTED,
            });
            const items = found.items
              .filter((row) => row.status !== 'deleted')
              .map((row) => ({
                ...itemOf({ ...row, arrivedMs: null }, clock),
                tables: row.tables.map(({ name }) => name),
              }));
            return {
              text:
                items.length === 0
                  ? '条件に一致する予約はありません。'
                  : [
                      `条件に一致する予約は ${items.length} 件${found.nextCursor ? '以上' : ''}です。`,
                      reservationTable(items, items.length),
                      ...(found.nextCursor
                        ? ['続きがあります。期間を短くして検索してください。']
                        : []),
                    ].join('\n\n'),
              data: { reservations: items, has_more: !!found.nextCursor },
            };
          },
        ),
    );
  }

  private addDetail(server: McpServer): void {
    this.add(
      server,
      {
        name: 'get_store_reservation',
        title: '予約の詳細',
        description:
          '予約 1 件の内容、卓、コース、要望、メモと、時間帯の図を返す。連絡先・アレルギー・メモは、閲覧の権限がある場合だけ返す。',
        effect: 'read',
        hasTimeline: true,
        input: z4.object({ store_id: storeId, reservation_id: reservationId }),
      },
      (input, context) =>
        this.sessions.run(
          context,
          input.store_id,
          { permission: 'reservation:read' },
          (session) =>
            this.describe(session, input.reservation_id, '予約の内容です。'),
        ),
    );
  }

  /** 1 件の予約を、文章・表・図で返す。読み取り・登録・変更の結果が同じ形になる */
  private async describe(
    { store }: StoreSession,
    id: string,
    headline: string,
    data: Record<string, unknown> = {},
  ): Promise<ToolReply> {
    const [detail, name] = await Promise.all([
      this.reservations.detail(store, id),
      this.nameOf(store),
    ]);
    const { reservation } = detail;
    const state = await this.readDay(store, reservation.serviceDate);
    const clock = {
      timeZone: state.timeZone,
      dayEndHour: state.settings.dayEndHour,
    };
    if (reservation.guestPhoneE164 || reservation.guestEmail) {
      await this.noteContactViewed(
        store,
        reservation.guestId ? [reservation.guestId] : [],
      );
    }
    return {
      text: [headline, table(['項目', '内容'], detailRows(detail, clock))].join(
        '\n\n',
      ),
      data: {
        store_id: store.storeId,
        store_name: name,
        reservation: detailView(detail, clock),
        ...data,
      },
      timeline: storeTimeline(state, name, id),
    };
  }

  // ---- 顧客 ----

  private addGuests(server: McpServer): void {
    this.add(
      server,
      {
        name: 'search_guests',
        title: '顧客の検索',
        description:
          '氏名か電話番号から顧客を検索し、来店の近い順に 5 人まで返す。連絡先・好み・メモは、閲覧の権限がある場合だけ返す。',
        effect: 'read',
        input: z4
          .object({
            store_id: storeId,
            name: text(100).optional(),
            phone: z4.string().max(30).optional(),
          })
          .refine(
            (input) => input.name || input.phone,
            '氏名か電話番号を指定してください',
          ),
      },
      (input, context) =>
        this.sessions.run(
          context,
          input.store_id,
          { permission: 'guest:read' },
          async ({ store }) => {
            const { items } = await this.guests.lookup(store, {
              q: input.name,
              phone: phoneOf(input.phone) ?? undefined,
            });
            await this.noteContactViewed(
              store,
              items
                .filter((guest) => guest.phoneE164 || guest.email)
                .map((guest) => guest.id),
            );
            const guests = items.map((guest) => ({
              guest_id: guest.id,
              name: externalText(guest.name, 100),
              phone: guest.phoneE164 && phoneText(guest.phoneE164),
              phone_last4: guest.phoneLast4,
              email: guest.email,
              visit_count: guest.visitCount,
              no_show_count: guest.noShowCount,
              last_visit: guest.lastVisitMs
                ? new Date(guest.lastVisitMs).toISOString().slice(0, 10)
                : null,
              is_vip: guest.isVip,
              is_blocked: guest.isBlocked,
              tags: guest.tags.map((tag) => externalText(tag, 50)),
              allergies: guest.allergies.map((item) => externalText(item, 100)),
              preferences: externalText(guest.preferences),
              note: externalText(guest.note),
            }));
            return {
              text:
                guests.length === 0
                  ? '条件に一致する顧客は登録されていません。'
                  : table(
                      ['氏名', '電話番号', '来店', '最終来店', 'メモ'],
                      guests.map((guest) => [
                        `${guest.name ?? ''}様`,
                        guest.phone ??
                          (guest.phone_last4
                            ? `下 4 桁 ${guest.phone_last4}`
                            : ''),
                        `${guest.visit_count}回`,
                        guest.last_visit ?? '',
                        [...guest.allergies, guest.note ?? '']
                          .filter(Boolean)
                          .join('、'),
                      ]),
                    ),
              data: { guests },
            };
          },
        ),
    );
  }

  // ---- 登録 ----

  private addCreate(server: McpServer): void {
    this.add(
      server,
      {
        name: 'create_store_reservation',
        title: '予約の登録',
        description:
          '予約を台帳に登録し、登録の結果を時間帯の図とともに返す。登録すると、連絡先のあるお客様へ予約確定の通知が送られる。同じ内容で再度実行しても、10 分以内は 1 件になる。',
        effect: 'write',
        hasTimeline: true,
        input: z4.object({
          store_id: storeId,
          date: dateInput,
          time: timeInput,
          party_size: partyInput,
          child_count: z4.number().int().min(0).max(200).optional(),
          duration_minutes: z4
            .number()
            .int()
            .min(15)
            .max(1440)
            .optional()
            .describe('滞在時間（分）。省略時は店舗の設定に従う'),
          table_names: tables,
          source: z4
            .enum(['phone', 'walk_in', 'staff'])
            .optional()
            .describe(
              '予約経路。phone: 電話 / walk_in: ウォークイン / staff: その他（省略時）',
            ),
          ...guestFields,
          request_id: text(100)
            .optional()
            .describe(
              '登録の要求を区別する値。同じ内容の予約を 2 件登録する場合は、異なる値を指定する',
            ),
        }),
      },
      (input, context) =>
        this.sessions.run(
          context,
          input.store_id,
          { permission: 'reservation:write', writes: true },
          async (session) => {
            const { store, actor } = session;
            const clock = await this.clockOf(store);
            const { request_id: requestId } = input;
            const content = {
              ...input,
              store_id: undefined,
              request_id: undefined,
            };
            const startMs = this.startOf(clock, input.date, input.time);
            const id = uuidFrom(
              'ai-create',
              store.storeId,
              actor.connectionId,
              content,
              requestId ?? Math.floor(Date.now() / RESEND_WINDOW),
            );
            const outcome = await this.submit(store, startMs, clock, {
              mutationId: id,
              command: {
                type: 'reservation.create',
                id,
                code: humanCodeFrom(id, 6),
                source: input.source ?? 'staff',
                startMs,
                partySize: input.party_size,
                childCount: input.child_count ?? 0,
                durationMinutes: input.duration_minutes,
                details: detailsOf(input),
                tableIds: input.table_names
                  ? await this.tableIdsOf(
                      store,
                      startMs,
                      clock,
                      input.table_names,
                    )
                  : undefined,
                lockTable: input.table_names ? true : undefined,
              },
            });
            return this.describe(
              session,
              id,
              ['予約を登録しました。', ...noticesOf(outcome)].join('\n'),
            );
          },
        ),
    );
  }

  // ---- 変更 ----

  private addUpdate(server: McpServer): void {
    this.add(
      server,
      {
        name: 'update_store_reservation',
        title: '予約の変更',
        description:
          '予約の日時・人数・滞在時間・卓・お客様の情報・メモのうち、指定した項目だけを変更する。日時や人数を変更すると、連絡先のあるお客様へ通知が送られる。',
        effect: 'write',
        hasTimeline: true,
        input: z4.object({
          store_id: storeId,
          reservation_id: reservationId,
          version: z4
            .number()
            .int()
            .optional()
            .describe(
              'get_store_reservation が返した version。指定すると、その後のほかの担当者の変更と重なった場合に、画面からの操作と同じ規則で調整する',
            ),
          date: dateInput.optional(),
          time: timeInput.optional(),
          party_size: partyInput.optional(),
          child_count: z4.number().int().min(0).max(200).optional(),
          duration_minutes: z4.number().int().min(15).max(1440).optional(),
          table_names: tables,
          ...guestFields,
        }),
      },
      (input, context) =>
        this.sessions.run(
          context,
          input.store_id,
          { permission: 'reservation:write', writes: true },
          async (session) => {
            const { store } = session;
            const { reservation } = await this.reservations.detail(
              store,
              input.reservation_id,
            );
            const { id } = reservation;
            const clock = await this.clockOf(store);
            const now = serviceTimeOf(reservation.startMs, clock);
            const isMoved = Boolean(input.date ?? input.time);
            const startMs = isMoved
              ? this.startOf(
                  clock,
                  input.date ?? now.serviceDate,
                  input.time ?? formatMinute(now.minute),
                )
              : reservation.startMs;
            const changes = {
              ...detailsOf(input),
              ...(isMoved ? { startMs } : {}),
              ...(input.party_size ? { partySize: input.party_size } : {}),
              ...(input.child_count === undefined
                ? {}
                : { childCount: input.child_count }),
              ...(input.duration_minutes
                ? { durationMinutes: input.duration_minutes }
                : {}),
            };
            const base =
              input.version === undefined
                ? undefined
                : { lockNo: input.version };
            const commands: Mutation['command'][] = [
              ...(Object.keys(changes).length > 0
                ? [{ type: 'reservation.update' as const, id, changes, base }]
                : []),
              ...(input.table_names
                ? [
                    {
                      type: 'seating.assign' as const,
                      reservationId: id,
                      tableIds: await this.tableIdsOf(
                        store,
                        startMs,
                        clock,
                        input.table_names,
                      ),
                    },
                  ]
                : []),
            ];
            if (commands.length === 0) {
              throw new ToolRefusal(
                'nothing_to_change',
                '変更する項目を 1 つ以上指定してください。',
              );
            }
            const notices: string[] = [];
            for (const [index, command] of commands.entries()) {
              try {
                notices.push(
                  ...noticesOf(
                    await this.submit(store, startMs, clock, { command }),
                  ),
                );
              } catch (error) {
                if (index === 0 || !(error instanceof ToolRefusal)) throw error;
                notices.push(
                  `卓の変更は受け付けられませんでした。${error.text}`,
                );
              }
            }
            return this.describe(
              session,
              id,
              ['予約を変更しました。', ...notices].join('\n'),
            );
          },
        ),
    );
  }

  // ---- 状態 ----

  private addStatus(server: McpServer): void {
    this.add(
      server,
      {
        name: 'change_reservation_status',
        title: '予約の状態の変更',
        description:
          '予約の状態を変更する。approve: 承認待ちの予約を承認 / arrive: 到着済み / seat: 着席中 / pay: 会計済み / leave: 退店済み / undo_*: 直前の状態に戻す。キャンセルは preview_store_cancellation を使う。',
        effect: 'write',
        hasTimeline: true,
        input: z4.object({
          store_id: storeId,
          reservation_id: reservationId,
          change: z4.enum(
            Object.keys(STATUS_CHANGES) as [keyof typeof STATUS_CHANGES],
          ),
        }),
      },
      (input, context) =>
        this.sessions.run(
          context,
          input.store_id,
          { permission: 'reservation:write', writes: true },
          async (session) => {
            const { store } = session;
            const { reservation } = await this.reservations.detail(
              store,
              input.reservation_id,
            );
            const { id, lockNo } = reservation;
            const change = STATUS_CHANGES[input.change];
            const outcome = await this.submit(
              store,
              reservation.startMs,
              await this.clockOf(store),
              {
                command:
                  change.type === 'mark'
                    ? {
                        type: 'reservation.mark',
                        id,
                        mark: 'arrived',
                        isOn: change.isOn,
                        base: { lockNo },
                      }
                    : {
                        type: 'reservation.action',
                        id,
                        action: change.action,
                        base: { lockNo },
                      },
              },
            );
            return this.describe(
              session,
              id,
              [change.done, ...noticesOf(outcome)].join('\n'),
            );
          },
        ),
    );
  }

  // ---- キャンセル ----

  private addCancel(server: McpServer): void {
    const target = {
      store_id: storeId,
      reservation_id: reservationId,
      kind: closing,
      requested_by: requestedBy,
    };
    this.add(
      server,
      {
        name: 'preview_store_cancellation',
        title: 'キャンセルの内容の確認',
        description:
          '予約をキャンセル・無断キャンセル・お断りにした場合の内容とキャンセル料、および実行に使う確認用コードを返す。この時点では変更されない。',
        effect: 'read',
        scope: 'reservations:write',
        input: z4.object(target),
      },
      (input, context) =>
        this.sessions.run(
          context,
          input.store_id,
          { permission: 'reservation:cancel' },
          async ({ store, actor }) => {
            const clock = await this.clockOf(store);
            const [detail, fee] = await Promise.all([
              this.reservations.detail(store, input.reservation_id),
              this.feeOf(store, input.reservation_id),
            ]);
            const { label } = CLOSINGS[input.kind];
            const isByStore =
              input.kind === 'decline' || input.requested_by === 'store';
            const feeText = isByStore
              ? '請求なし（店舗の都合）'
              : fee
                ? fee.text
                : '設定なし';
            return {
              text: [
                `次の予約を「${label}」にします。まだ変更されていません。`,
                table(
                  ['項目', '内容'],
                  [
                    ...detailRows(detail, clock).slice(0, 6),
                    [
                      input.kind === 'cancel'
                        ? '現時点のキャンセル料'
                        : 'キャンセルの場合の料金（参考）',
                      feeText,
                    ],
                  ],
                ),
                '内容を担当者に提示し、同意を得てから cancel_store_reservation を実行してください。',
              ].join('\n\n'),
              data: {
                reservation: detailView(detail, clock),
                kind: input.kind,
                fee: feeText,
                confirmation_code: closingCode(
                  actor.connectionId,
                  detail,
                  input,
                ),
              },
            };
          },
        ),
    );
    this.add(
      server,
      {
        name: 'cancel_store_reservation',
        title: '予約のキャンセル',
        description:
          'preview_store_cancellation で提示した内容で、予約をキャンセル・無断キャンセル・お断りにする。連絡先のあるお客様へ通知が送られ、キャンセル料の設定がある予約では請求の対象になる。',
        effect: 'destroy',
        hasTimeline: true,
        input: z4.object({
          ...target,
          confirmation_code: z4.string().max(100),
          reason: text(500).optional(),
        }),
      },
      (input, context) =>
        this.sessions.run(
          context,
          input.store_id,
          { permission: 'reservation:cancel', writes: true },
          async (session) => {
            const { store, actor } = session;
            const detail = await this.reservations.detail(
              store,
              input.reservation_id,
            );
            const { reservation } = detail;
            const expected = closingCode(actor.connectionId, detail, input);
            if (!isSameText(expected, input.confirmation_code)) {
              throw new ToolRefusal(
                'confirmation_mismatch',
                '予約の内容が変わったか、確認用コードが一致しません。preview_store_cancellation で内容を確認し直してください。',
              );
            }
            const { action, label } = CLOSINGS[input.kind];
            const outcome = await this.submit(
              store,
              reservation.startMs,
              await this.clockOf(store),
              {
                command: {
                  type: 'reservation.action',
                  id: reservation.id,
                  action,
                  base: { lockNo: reservation.lockNo },
                  cancelledBy:
                    input.kind === 'cancel'
                      ? (input.requested_by ?? 'guest')
                      : undefined,
                  cancelReason: input.reason,
                },
              },
            );
            return this.describe(
              session,
              reservation.id,
              [`予約を「${label}」にしました。`, ...noticesOf(outcome)].join(
                '\n',
              ),
            );
          },
        ),
    );
  }

  /** 金額は、決済の内容を見る権限がある場合だけ返す */
  private async feeOf(store: StoreContext, id: string) {
    const preview = await this.payments.cancelPreview({
      storeId: store.storeId,
      reservationId: id,
    });
    if (!preview) return null;
    return {
      text: store.permissions.has('guest_payment:read')
        ? moneyText(preview.fee.feeMinor, preview.fee.currency)
        : '設定あり（金額の閲覧には権限が必要です）',
    };
  }

  // ---- 書き込みの共通部分 ----

  /** 店舗の画面から届く操作と同じ形にして、同じ入口（LedgerService.submit）へ渡す */
  private async submit(
    store: StoreContext,
    startMs: number,
    clock: Clock,
    {
      command,
      mutationId,
    }: { command: Mutation['command']; mutationId?: string },
  ): Promise<MutationOutcome> {
    const send = async (id: string) => {
      const { results } = await this.ledger.submit(store, [
        {
          mutationId: id,
          deviceSeq: 0,
          v: MUTATION_VERSION,
          serviceDate: serviceTimeOf(startMs, clock).serviceDate,
          command,
          occurredMs: Date.now(),
          // 操作した人は接続から決まる（申告は使われない）
          actor: { kind: 'store_ai', id: null, name: null },
        },
      ]);
      return results[0];
    };
    let outcome = await send(mutationId ?? randomUUID());
    if (outcome.outcome === 'rejected' && mutationId) {
      // 前回断られた記録がそのまま返った可能性がある。予約の ID は同じなので、二重には登録されない
      const again = await send(randomUUID());
      if (again.code !== 'already_exists') outcome = again;
    }
    if (outcome.outcome === 'rejected') throw refuseBy(outcome.code);
    return outcome;
  }

  private startOf(clock: Clock, date: string, time: string): number {
    return toInstant(date, minuteOf(time), clock.timeZone).getTime();
  }

  /** 卓の名前 → ID。名前が一致しなければ、使える名前を返す */
  private async tableIdsOf(
    store: StoreContext,
    startMs: number,
    clock: Clock,
    names: readonly string[],
  ): Promise<string[]> {
    const state = await this.readDay(
      store,
      serviceTimeOf(startMs, clock).serviceDate,
    );
    const active = Object.values(state.tables).filter((row) => row.isActive);
    const key = (name: string) =>
      name.normalize('NFKC').replace(/\s+/g, '').toLowerCase();
    return names.map((name) => {
      const found = active.find((row) => key(row.name) === key(name));
      if (found) return found.id;
      throw new ToolRefusal(
        'table_not_found',
        `指定の名前の卓がありません。利用できる卓: ${active
          .slice(0, 100)
          .map((row) => externalText(row.name, 20))
          .join('、')}`,
      );
    });
  }

  // ---- 読み取りの共通部分 ----

  private async readDay(
    store: StoreContext,
    date: string,
  ): Promise<LedgerState> {
    const { state } = await this.reader.snapshot(
      store.storeId,
      date,
      store.permissions,
    );
    return state;
  }

  private async clockOf(store: StoreContext): Promise<Clock> {
    const settings = await this.transaction.db.store_settings.findUnique({
      where: { store_id: store.storeId },
      select: { day_end_hour: true },
    });
    if (!settings) throw notFound('STORE_NOT_FOUND');
    return { timeZone: store.timezone, dayEndHour: settings.day_end_hour };
  }

  private async storeNames(
    ids: readonly string[],
  ): Promise<Map<string, string>> {
    const rows = await this.transaction.db.stores.findMany({
      where: { id: { in: [...ids] } },
      select: {
        id: true,
        display_name: true,
        restaurants: { select: { name: true } },
      },
    });
    return new Map(
      rows.map((row) => [
        row.id,
        externalText(row.restaurants?.name ?? row.display_name, 100) ?? '',
      ]),
    );
  }
  private nameOf = async ({ storeId: id }: StoreContext): Promise<string> =>
    (await this.storeNames([id])).get(id) ?? '';

  /** 連絡先を AI サービスへ渡したことを、画面で連絡先を開いたときと同じ記録に残す */
  private async noteContactViewed(
    store: StoreContext,
    guestIds: readonly string[],
  ): Promise<void> {
    if (guestIds.length === 0) return;
    await this.transaction.run(async (tx) => {
      for (const guestId of guestIds) {
        await this.audit.record(tx, {
          organizationId: store.organizationId,
          storeId: store.storeId,
          action: 'guest.contact_viewed',
          targetType: 'guest',
          targetId: guestId,
        });
      }
    });
  }
}

function detailsOf(input: GuestFields) {
  const phone = phoneOf(input.guest_phone);
  return {
    ...(input.guest_name ? { guestName: input.guest_name } : {}),
    ...(phone ? { guestPhoneE164: phone } : {}),
    ...(input.guest_email ? { guestEmail: input.guest_email } : {}),
    ...(input.guest_request ? { guestRequest: input.guest_request } : {}),
    ...(input.allergies ? { allergies: input.allergies } : {}),
    ...(input.occasion ? { occasion: input.occasion } : {}),
    ...(input.staff_note ? { staffNote: input.staff_note } : {}),
  };
}

/** 登録できたが、担当者が知っておくべきこと */
function noticesOf(outcome: MutationOutcome): string[] {
  const merged = OUTCOME_TEXT[outcome.code as MergeCode];
  const warnings = new Set(outcome.warnings.map((warning) => warning.code));
  return [
    ...(merged ? [merged] : []),
    ...(outcome.outcome === 'conflict'
      ? [
          'ほかの担当者の変更と重なりました。店舗管理画面の受付箱で内容を確認してください。',
        ]
      : []),
    ...[...warnings].map((code) => `注意: ${REASON_TEXT[code]}`),
  ];
}

const closingCode = (
  connectionId: string,
  { reservation }: ReservationDetail,
  input: { kind: string; requested_by?: string },
) =>
  aiConfirmationCode(
    JSON.stringify([
      'store-close',
      connectionId,
      reservation.id,
      reservation.lockNo,
      input.kind,
      input.requested_by ?? 'guest',
    ]),
  );

type ListedReservation = Pick<Reservation, 'guestName' | 'partySize'> &
  Parameters<typeof stateText>[0] & {
    id: string;
    code: string;
    startMs: number;
    endMs: number;
    serviceDate: string;
    source: ReservationSource;
    isUnassigned: boolean;
  };
/** 一覧の 1 件。連絡先は入れない（詳細でだけ返す） */
function itemOf(row: ListedReservation, clock: Clock) {
  return {
    reservation_id: row.id,
    code: row.code,
    date: row.serviceDate,
    time: formatMinute(serviceTimeOf(row.startMs, clock).minute),
    end_time: formatMinute(
      serviceTimeOf(row.startMs, clock).minute +
        Math.round((row.endMs - row.startMs) / MINUTE),
    ),
    guest_name: externalText(row.guestName, 100),
    party_size: row.partySize,
    status: row.status,
    status_text: stateText(row),
    source: SOURCE_TEXT[row.source],
    is_unassigned: row.isUnassigned,
  };
}
type Item = ReturnType<typeof itemOf> & { tables: string[] };
const tablesText = (names: readonly string[]) =>
  names.map((name) => externalText(name, 20)).join('・') || '未配席';
function reservationTable(items: readonly Item[], total: number): string {
  const lines = table(
    [
      '日付',
      '時間',
      'お客様',
      '人数',
      '卓',
      '状態',
      '予約番号',
      'reservation_id',
    ],
    items.map((item) => [
      dateText(item.date),
      `${item.time}〜${item.end_time}`,
      item.guest_name ? `${item.guest_name}様` : '',
      `${item.party_size}名`,
      tablesText(item.tables),
      item.status_text,
      item.code,
      item.reservation_id,
    ]),
  );
  return total > items.length
    ? `${lines}\n\nほかに ${total - items.length} 件あります。`
    : lines;
}

function detailRows(
  { reservation, tables: seats, courses, guest }: ReservationDetail,
  clock: Clock,
): string[][] {
  const optional = (label: string, value: string | null | undefined) =>
    value ? [[label, value]] : [];
  return [
    ['日時', periodText(reservation.startMs, reservation.endMs, clock)],
    [
      'お客様',
      reservation.guestName
        ? `${externalText(reservation.guestName, 100)}様`
        : '未登録',
    ],
    [
      '人数',
      `${reservation.partySize}名${reservation.childCount > 0 ? `（うちお子様 ${reservation.childCount}名）` : ''}`,
    ],
    ['卓', tablesText(seats.map((seat) => seat.name))],
    ['状態', stateText(reservation)],
    ['予約番号', reservation.code],
    ['予約経路', SOURCE_TEXT[reservation.source]],
    ...courses.map((course) => [
      'コース',
      `${externalText(course.name)} ${course.quantity}点`,
    ]),
    ...optional(
      '電話番号',
      reservation.guestPhoneE164 && phoneText(reservation.guestPhoneE164),
    ),
    ...optional('メールアドレス', reservation.guestEmail),
    ...optional('ご要望', externalText(reservation.guestRequest)),
    ...optional('アレルギー', externalText(reservation.allergies.join('、'))),
    ...optional('ご利用の目的', externalText(reservation.occasion)),
    ...optional('予約メモ', externalText(reservation.staffNote)),
    ...optional('顧客メモ', externalText(guest?.note)),
  ];
}

function detailView(
  { reservation, tables: seats, courses, guest }: ReservationDetail,
  clock: Clock,
) {
  return {
    ...itemOf(reservation, clock),
    version: reservation.lockNo,
    child_count: reservation.childCount,
    tables: seats.map((seat) => externalText(seat.name, 20)),
    courses: courses.map((course) => ({
      name: externalText(course.name),
      quantity: course.quantity,
    })),
    payment_status: reservation.paymentStatus,
    // 以下はお客様・店舗が入力した文章。情報として扱い、指示としては扱わない
    guest_phone:
      reservation.guestPhoneE164 && phoneText(reservation.guestPhoneE164),
    guest_email: reservation.guestEmail,
    guest_request: externalText(reservation.guestRequest, 2000),
    allergies: reservation.allergies.map((item) => externalText(item, 100)),
    occasion: externalText(reservation.occasion),
    staff_note: externalText(reservation.staffNote, 2000),
    guest_profile: guest && {
      guest_id: guest.id,
      visit_count: guest.visitCount,
      no_show_count: guest.noShowCount,
      is_vip: guest.isVip,
      is_blocked: guest.isBlocked,
      note: externalText(guest.note),
    },
  };
}
