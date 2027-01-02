import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  MessageList,
  MessageListInput,
  MessageRecord,
  MessageSettings,
  MessageSettingsInput,
  SaveTemplateInput,
  SendMessageInput,
  TemplateKey,
  TestMessageInput,
  TestMessageResult,
} from '@shared/contracts/messaging';
import {
  checkText,
  chooseChannel,
  defaultText,
  maskRecipient,
  type MessageChannel,
  type MessageKind,
  messageVars,
  renderMessage,
} from '@shared/domain/messaging';
import {
  AuditService,
  BusinessTransaction,
  forbidden,
  notFound,
  type StoreContext,
  tooManyRequests,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { uuidFrom } from '../../../core/business/content-hash';
import { LedgerWriter, OutboxDispatcher } from '../../../core/ledger';
import {
  isAppReservation,
  NOTICE_KEY_PREFIX,
} from '../../guest-notices/notice-outbox';
import { GuestChangesService } from '../guests/guest-changes.service';
import { BROADCAST } from './broadcasts.service';
import { digestOf, stateKindOf } from './message-choice';
import {
  type Contents,
  hasLinkBase,
  MessageComposer,
  readContents,
  sampleLink,
} from './message-composer';
import { MessageDeliveryService } from './message-delivery.service';
import { toSummaries } from './message-record';
import { MessageSender, sendForScreen } from './message-sender';

const HOUR = 3_600_000;
const CHANNEL: MessageChannel = 'email';
/** 1 店舗が 1 日にテスト送信できる数。店舗名の差出人で、任意の宛先へ大量に送信されることを防ぐ */
const MAX_TESTS_PER_DAY = 30;
const TEST_SENT = 'message_template.test_sent';

/** #2194 文の編集・送った記録・送り直し */
@Injectable()
export class MessagesService {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly composer: MessageComposer,
    private readonly delivery: MessageDeliveryService,
    private readonly dispatcher: OutboxDispatcher,
    private readonly sender: MessageSender,
    private readonly audit: AuditService,
    private readonly writer: LedgerWriter,
    private readonly guests: GuestChangesService,
  ) {}

  async settings(context: StoreContext): Promise<MessageSettings> {
    const { storeId } = context;
    const { db } = this.transaction;
    const [templates, settings, store] = await Promise.all([
      db.message_templates.findMany({
        // 過去に登録された、ほかの経路の文は返さない
        where: { store_id: storeId, channel: CHANNEL, body: { not: null } },
        orderBy: [{ kind: 'asc' }, { language: 'asc' }],
      }),
      db.store_settings.findUniqueOrThrow({
        where: { store_id: storeId },
        select: {
          remind_enabled: true,
          remind_hours_before: true,
          reply_to_email: true,
        },
      }),
      this.composer.readStore(storeId),
    ]);
    return {
      templates: templates.map((row) => ({
        ...(row as unknown as TemplateKey),
        kind: row.kind as MessageKind,
        subject: row.subject,
        body: row.body ?? '',
        updatedMs: row.updated_at.getTime(),
      })),
      remindEnabled: settings.remind_enabled,
      remindHoursBefore: settings.remind_hours_before,
      replyToEmail: settings.reply_to_email,
      store: { name: store.name, phone: store.phone, address: store.address },
      isPractice: this.sender.isPracticeFor(context.isDemo),
      sampleUrl: hasLinkBase() ? sampleLink() : null,
    };
  }

  /** 既定の文と同じものは «直していない» に戻す。既定の文を良くしたときに、その店にも届く */
  async saveTemplate(
    store: StoreContext,
    key: TemplateKey,
    text: SaveTemplateInput,
  ): Promise<void> {
    const problems = checkText(key.kind, text);
    if (problems.length > 0) {
      throw unprocessable('MESSAGE_TEXT_INVALID', undefined, { problems });
    }
    const standard = defaultText(key.kind, key.language);
    if (standard.subject === text.subject && standard.body === text.body) {
      return this.resetTemplate(store, key);
    }
    await this.transaction.run(async (tx) => {
      const where = {
        store_id_kind_channel_language: { store_id: store.storeId, ...key },
      };
      const data = { ...text, updated_at: new Date() };
      await tx.message_templates.upsert({
        where,
        create: { store_id: store.storeId, ...key, ...data },
        update: data,
      });
      await this.record(tx, store, 'message_template.updated', { ...key });
    });
  }

  async resetTemplate(store: StoreContext, key: TemplateKey): Promise<void> {
    await this.transaction.run(async (tx) => {
      const { count } = await tx.message_templates.deleteMany({
        where: { store_id: store.storeId, ...key },
      });
      if (count === 0) return;
      await this.record(tx, store, 'message_template.reset', { ...key });
    });
  }

  async saveSettings(
    store: StoreContext,
    input: MessageSettingsInput,
  ): Promise<void> {
    const data = {
      remind_enabled: input.remindEnabled,
      remind_hours_before: input.remindHoursBefore,
      reply_to_email: input.replyToEmail,
    };
    const fields = Object.entries(data)
      .filter(([, value]) => value !== undefined)
      .map(([key]) => key);
    if (fields.length === 0) return;
    await this.transaction.run(async (tx) => {
      await tx.store_settings.update({
        where: { store_id: store.storeId },
        data: { ...data, updated_at: new Date() },
        select: { store_id: true },
      });
      await this.record(tx, store, 'message_settings.updated', { fields });
    });
  }

  /**
   * 見本の予約の内容で 1 通送信する。
   *
   * 【設計】宛先を指定できるため、店舗名を使った迷惑な送信に悪用されないよう、1 日の回数を DB で数え、だれが
   * どの文を送信したかを操作の履歴に残す。件名で、テスト送信であることが分かるようにする
   */
  async sendTest(
    store: StoreContext,
    to: string,
    { kind, language, subject, body }: TestMessageInput,
  ): Promise<TestMessageResult> {
    const custom = { subject, body };
    const problems = checkText(kind, custom);
    if (problems.length > 0) {
      throw unprocessable('MESSAGE_TEXT_INVALID', undefined, { problems });
    }
    const info = await this.composer.readStore(store.storeId);
    const startMs = Math.ceil(Date.now() / HOUR) * HOUR + 24 * HOUR;
    const text = renderMessage(
      { kind, language },
      messageVars(
        {
          guestName: null,
          storeName: info.name,
          storePhone: info.phone,
          storeAddress: info.address,
          timeZone: info.timeZone,
          startMs,
          partySize: 2,
          courseNames: [],
          code: 'SAMPLE',
          url: sampleLink(),
          deadlineMs: startMs - HOUR,
        },
        language,
      ),
      custom,
    );
    const id = randomUUID();
    await this.countTest(store, { id, channel: CHANNEL, language, kind, to });
    await sendForScreen(this.sender, {
      id,
      storeId: store.storeId,
      channel: CHANNEL,
      to,
      fromName: info.name,
      replyTo: info.replyTo,
      subject: text.subject && `【テスト送信】${text.subject}`,
      body: text.body,
      isDemo: store.isDemo,
    });
    return { to, isPractice: this.sender.isPracticeTo(to, store.isDemo) };
  }

  private async countTest(
    store: StoreContext,
    test: TemplateKey & { id: string; to: string },
  ): Promise<void> {
    await this.transaction.run(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('message-test:' || ${store.storeId}, 0))`;
      const count = await tx.audit_logs.count({
        where: {
          store_id: store.storeId,
          action: TEST_SENT,
          created_at: { gt: new Date(Date.now() - 24 * HOUR) },
        },
      });
      if (count >= MAX_TESTS_PER_DAY) {
        throw tooManyRequests('MESSAGE_TEST_LIMIT_REACHED');
      }
      const { to, ...detail } = test;
      await this.record(tx, store, TEST_SENT, {
        ...detail,
        to: maskRecipient(to),
      });
    });
  }

  async list(
    store: StoreContext,
    input: MessageListInput,
  ): Promise<MessageList> {
    const { db } = this.transaction;
    const { reservationId } = input;
    const ids = await this.pageOf(store, input);
    const rows = await db.messages.findMany({
      where: { id: { in: ids } },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    });
    const items = rows.slice(0, input.limit);
    const reservations = await db.reservations.findMany({
      where: { id: { in: items.flatMap((row) => row.reservation_id ?? []) } },
      select: {
        id: true,
        code: true,
        guest_name: true,
        start_at: true,
        service_date: true,
      },
    });
    const byId = new Map(reservations.map((row) => [row.id, row]));
    const summaries = await toSummaries(db, items);
    const isOwn =
      reservationId !== undefined &&
      (await db.reservations.count({
        where: { id: reservationId, store_id: store.storeId },
      })) > 0;
    const canReadContact = store.permissions.has('guest:read_contact');
    return {
      items: items.map((row, index) => {
        const target = byId.get(row.reservation_id ?? '');
        return {
          ...summaries[index],
          language: row.language as MessageRecord['language'],
          subject: row.subject,
          body: canReadContact ? row.body : null,
          reservation: target
            ? {
                id: target.id,
                code: target.code,
                guestName: target.guest_name,
                startMs: target.start_at.getTime(),
                serviceDate: target.service_date.toISOString().slice(0, 10),
              }
            : null,
        };
      }),
      nextCursor: rows.length > input.limit ? (items.at(-1)?.id ?? null) : null,
      ...(isOwn
        ? { isAppGuest: await isAppReservation(db, reservationId) }
        : {}),
    };
  }

  /**
   * 1 ページ分の ID。続きがあるかを見るため、1 件多く読む。一斉送信の下書きは «送った記録» ではないため除く。
   * 状態で絞り込むときは、アプリ内通知で知らせた «未送信» も除く（店舗の対応が要らない）
   */
  private async pageOf(
    { storeId }: StoreContext,
    { reservationId, status, cursor, limit }: MessageListInput,
  ): Promise<string[]> {
    const rows = await this.transaction.db.$queryRaw<{ id: string }[]>`
      SELECT m.id FROM booking.messages m
      WHERE m.store_id = ${storeId}::uuid AND m.kind <> ${BROADCAST}
        AND (${reservationId ?? null}::uuid IS NULL OR m.reservation_id = ${reservationId ?? null}::uuid)
        AND (${status === undefined} OR (m.status = ANY(${status ?? []}) AND NOT (
          m.status = 'skipped' AND EXISTS (
            SELECT 1 FROM notifications n WHERE n.idempotency_key = ${NOTICE_KEY_PREFIX}::text || m.id))))
        AND (${cursor ?? null}::uuid IS NULL OR (m.created_at, m.id) < (
          SELECT c.created_at, c.id FROM booking.messages c WHERE c.id = ${cursor ?? null}::uuid))
      ORDER BY m.created_at DESC, m.id DESC
      LIMIT ${limit + 1}`;
    return rows.map(({ id }) => id);
  }

  /**
   * 現在の予約の内容で、もう 1 通送信する。店舗の担当者の操作のため、待たずに送信を始める。
   *
   * 【設計】宛先の修正は «予約 → 顧客 → 送信» の順に別々に確定させる。どの段階も同じ requestId の 2 回目では
   * 何も変わらないため、途中で失敗しても、同じ内容で再度実行すれば残りだけが行われる
   */
  async sendNow(store: StoreContext, input: SendMessageInput): Promise<void> {
    const { contact, reservationId } = input;
    if (contact) {
      if (!store.permissions.has('guest:read_contact')) {
        throw forbidden('PERMISSION_DENIED');
      }
      const row = await readContents(this.transaction.db, reservationId);
      // 送信できないと分かっている場合は、連絡先も変更しない
      this.planOf(store, row && { ...row, ...columnsOf(contact) }, input);
      await this.saveContact(store, reservationId, contact, input.requestId);
    }
    const isQueued = await this.transaction.run(async (tx) => {
      const row = await readContents(tx, reservationId);
      const plan = this.planOf(store, row, input);
      const id = await this.delivery.queue(tx, {
        storeId: store.storeId,
        reservationId,
        ...plan,
      });
      return id !== null;
    });
    if (isQueued) this.dispatcher.kick();
  }

  /** 送信する種類と宛先を決める。送信できない場合は理由を返す */
  private planOf(
    { storeId }: StoreContext,
    row: Contents | null,
    input: SendMessageInput,
  ) {
    if (row?.store_id !== storeId) throw notFound('RESERVATION_NOT_FOUND');
    const isPast = row.start_at.getTime() <= Date.now();
    const canRemind = row.status === 'confirmed';
    const kind =
      input.kind === 'reminder'
        ? canRemind && 'reminder'
        : stateKindOf(row, null);
    if (!kind || isPast) throw unprocessable('MESSAGE_NOT_SENDABLE');
    const contact = { email: row.guest_email };
    if (!chooseChannel(contact)) throw unprocessable('MESSAGE_NO_CONTACT');
    return {
      kind,
      contact,
      language: row.guest_language,
      dedupeKey: `manual:${input.requestId}:${digestOf(row)}`,
    } as const;
  }

  private async saveContact(
    store: StoreContext,
    reservationId: string,
    contact: NonNullable<SendMessageInput['contact']>,
    requestId: string,
  ): Promise<void> {
    const row = await this.transaction.db.reservations.findUniqueOrThrow({
      where: { id: reservationId },
      select: { service_date: true, guest_id: true },
    });
    if (row.guest_id && !store.permissions.has('guest:write')) {
      throw forbidden('PERMISSION_DENIED');
    }
    const { outcome } = await this.writer.write({
      storeId: store.storeId,
      mutationId: uuidFrom('message_contact', store.storeId, requestId),
      serviceDate: row.service_date.toISOString().slice(0, 10),
      command: {
        type: 'reservation.update',
        id: reservationId,
        changes: {
          ...(contact.email === undefined ? {} : { guestEmail: contact.email }),
          ...(contact.phoneE164 === undefined
            ? {}
            : { guestPhoneE164: contact.phoneE164 }),
        },
      },
      channel: 'staff',
    });
    if (outcome === 'rejected') throw unprocessable('MESSAGE_NOT_SENDABLE');
    // 顧客にまだ結び付いていない予約は、結び付けるときに、修正した連絡先が使われる（guest-linker.service.ts）
    if (row.guest_id) {
      await this.guests.correctContact(store, row.guest_id, contact);
    }
  }

  private record(
    tx: Tx,
    { organizationId, storeId }: StoreContext,
    action: string,
    detail: { [key: string]: string | string[] },
  ): Promise<void> {
    return this.audit.record(tx, {
      organizationId,
      storeId,
      action,
      targetType: 'message_template',
      detail,
    });
  }
}

const columnsOf = ({
  email,
  phoneE164,
}: NonNullable<SendMessageInput['contact']>) => ({
  ...(email === undefined ? {} : { guest_email: email }),
  ...(phoneE164 === undefined ? {} : { guest_phone_e164: phoneE164 }),
});
