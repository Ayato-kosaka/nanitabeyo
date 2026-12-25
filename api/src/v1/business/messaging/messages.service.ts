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
} from '@shared/contracts/messaging';
import {
  checkText,
  chooseChannel,
  defaultText,
  type MessageKind,
  type MessageLanguage,
  messageVars,
  renderMessage,
} from '@shared/domain/messaging';
import {
  AuditService,
  BusinessTransaction,
  notFound,
  type StoreContext,
  type Tx,
  unprocessable,
} from '../../../core/business';
import { OutboxDispatcher } from '../../../core/ledger';
import { BROADCAST } from './broadcasts.service';
import { digestOf, stateKindOf } from './message-choice';
import { linkOf, MessageComposer, readContents } from './message-composer';
import { MessageDeliveryService } from './message-delivery.service';
import { MessageSender } from './message-sender';

const HOUR = 3_600_000;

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
  ) {}

  async settings({ storeId }: StoreContext): Promise<MessageSettings> {
    const { db } = this.transaction;
    const [templates, settings, store] = await Promise.all([
      db.message_templates.findMany({
        where: { store_id: storeId, body: { not: null } },
        orderBy: [{ kind: 'asc' }, { channel: 'asc' }, { language: 'asc' }],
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
      isPractice: this.sender.isPractice,
    };
  }

  /** 既定の文と同じものは «直していない» に戻す。既定の文を良くしたときに、その店にも届く */
  async saveTemplate(
    store: StoreContext,
    key: TemplateKey,
    { subject, body }: SaveTemplateInput,
  ): Promise<void> {
    const text = { subject: key.channel === 'email' ? subject : null, body };
    const problems = checkText(key.kind, key.channel, text);
    if (problems.length > 0) {
      throw unprocessable('MESSAGE_TEXT_INVALID', undefined, { problems });
    }
    const standard = defaultText(key.kind, key.channel, key.language);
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

  /** 見本の予約で、押した人のメールへ 1 通送る */
  async sendTest(
    { storeId }: StoreContext,
    to: string,
    input: { kind: MessageKind; language: MessageLanguage } & SaveTemplateInput,
  ): Promise<void> {
    const { kind, language } = input;
    const custom = { subject: input.subject, body: input.body };
    const problems = checkText(kind, 'email', custom);
    if (problems.length > 0) {
      throw unprocessable('MESSAGE_TEXT_INVALID', undefined, { problems });
    }
    const store = await this.composer.readStore(storeId);
    const startMs = Math.ceil(Date.now() / HOUR) * HOUR + 24 * HOUR;
    const text = renderMessage(
      { kind, channel: 'email', language },
      messageVars(
        {
          guestName: null,
          storeName: store.name,
          storePhone: store.phone,
          storeAddress: store.address,
          timeZone: store.timeZone,
          startMs,
          partySize: 2,
          courseNames: [],
          code: 'SAMPLE',
          url: linkOf('sample'),
          deadlineMs: startMs - HOUR,
        },
        language,
      ),
      custom,
    );
    await this.sender.send({
      id: randomUUID(),
      storeId,
      channel: 'email',
      to,
      fromName: store.name,
      replyTo: store.replyTo,
      ...text,
    });
  }

  async list(
    store: StoreContext,
    input: MessageListInput,
  ): Promise<MessageList> {
    const { db } = this.transaction;
    const rows = await db.messages.findMany({
      where: {
        store_id: store.storeId,
        // 一斉送信の下書きは «送った記録» ではない
        kind: { not: BROADCAST },
        ...(input.reservationId ? { reservation_id: input.reservationId } : {}),
        ...(input.status ? { status: { in: input.status } } : {}),
      },
      orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      take: input.limit + 1,
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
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
    const canReadContact = store.permissions.has('guest:read_contact');
    return {
      items: items.map((row) => {
        const target = byId.get(row.reservation_id ?? '');
        return {
          ...toRecord(row),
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
    };
  }

  /** いまの内容で、もう 1 通送る。店の人が押したので待たせずに送り始める */
  async sendNow(store: StoreContext, input: SendMessageInput): Promise<void> {
    const { storeId } = store;
    const isQueued = await this.transaction.run(async (tx) => {
      const row = await readContents(tx, input.reservationId);
      if (row?.store_id !== storeId) throw notFound('RESERVATION_NOT_FOUND');
      const isPast = row.start_at.getTime() <= Date.now();
      const canRemind = row.status === 'confirmed';
      const kind =
        input.kind === 'reminder'
          ? canRemind && 'reminder'
          : stateKindOf(row, null);
      if (!kind || isPast) throw unprocessable('MESSAGE_NOT_SENDABLE');
      const contact = {
        email: row.guest_email,
        phoneE164: row.guest_phone_e164,
      };
      if (!chooseChannel(contact)) throw unprocessable('MESSAGE_NO_CONTACT');
      const id = await this.delivery.queue(tx, {
        storeId,
        kind,
        reservationId: row.id,
        contact,
        language: row.guest_language,
        dedupeKey: `manual:${input.requestId}:${digestOf(row)}`,
      });
      return id !== null;
    });
    if (isQueued) this.dispatcher.kick();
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

type Row = Awaited<
  ReturnType<BusinessTransaction['db']['messages']['findMany']>
>[number];
const toRecord = (row: Row) => ({
  id: row.id,
  kind: row.kind as MessageRecord['kind'],
  channel: row.channel as MessageRecord['channel'],
  language: row.language as MessageRecord['language'],
  recipient: row.recipient_masked,
  status: row.status as MessageRecord['status'],
  error: row.error_code as MessageRecord['error'],
  subject: row.subject,
  createdMs: row.created_at.getTime(),
  sentMs: row.sent_at?.getTime() ?? null,
});
