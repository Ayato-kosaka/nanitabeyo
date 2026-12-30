import { Injectable } from '@nestjs/common';
import { LINK_CODE_LENGTH } from '@shared/domain/guestLink';
import {
  type MessageChannel,
  type MessageFacts,
  type MessageKind,
  type MessageLanguage,
  messageLanguageOf,
  type MessageText,
  messageVars,
  renderMessage,
} from '@shared/domain/messaging';
import { formatMoney } from '@shared/domain/paymentPolicy';
import {
  BusinessTransaction,
  type Tx,
  unavailable,
} from '../../../core/business';
import { issueGuestLink } from '../../../core/business/guest-links';
import {
  guestLinkToken,
  hashSecret,
  payLinkToken,
} from '../../../core/business/secrets';
import { env } from '../../../core/config/env';
import { buildRestaurantProfile } from '../../restaurants/restaurant-profile';

export type MessageStore = {
  storeId: string;
  organizationId: string;
  name: string;
  phone: string | null;
  address: string | null;
  timeZone: string;
  replyTo: string | null;
};
export type Contact = { email: string | null; phoneE164: string | null };
/** 送る中身。店の名前や時刻は «送るとき» の値を使う（積んだ後に直した内容が届くように） */
export type MessageSubject = {
  store: MessageStore;
  contact: Contact;
  language: MessageLanguage;
  facts: MessageFacts;
  /** URL のうち、ページを開くための値。記録に残す本文では伏せる */
  token: string;
  status: string;
  startMs: number | null;
};

/** #2194 予約・待ちから、客へ送る 1 通を組み立てる */
@Injectable()
export class MessageComposer {
  constructor(private readonly transaction: BusinessTransaction) {}

  async readStore(storeId: string): Promise<MessageStore> {
    const row = await this.transaction.db.stores.findUniqueOrThrow({
      where: { id: storeId },
      select: {
        organization_id: true,
        display_name: true,
        timezone: true,
        draft_links: true,
        store_settings: { select: { reply_to_email: true } },
        restaurants: {
          select: {
            name: true,
            address: true,
            latitude: true,
            longitude: true,
            restaurant_links: {
              where: { kind: 'phone', hidden_at: null },
              select: {
                kind: true,
                value: true,
                source: true,
                fetched_at: true,
              },
            },
          },
        },
      },
    });
    const { restaurants: master } = row;
    const draft = row.draft_links as { phone?: string | null } | null;
    return {
      storeId,
      organizationId: row.organization_id,
      name: master?.name ?? row.display_name ?? '',
      phone: master
        ? (buildRestaurantProfile(master).phone?.display ?? null)
        : (draft?.phone ?? null),
      address: master?.address ?? null,
      timeZone: row.timezone,
      replyTo: row.store_settings?.reply_to_email ?? null,
    };
  }

  async ofReservation(reservationId: string): Promise<MessageSubject | null> {
    const { db } = this.transaction;
    const row = await db.reservations.findUnique({
      where: { id: reservationId },
    });
    if (!row) return null;
    const [store, courses] = await Promise.all([
      this.readStore(row.store_id),
      db.reservation_courses.findMany({
        where: { reservation_id: reservationId },
        orderBy: { id: 'asc' },
        select: { name: true },
      }),
    ]);
    const token = await this.ensureToken('m', row, row.manage_token_hash);
    const startMs = row.start_at.getTime();
    return {
      store,
      contact: { email: row.guest_email, phoneE164: row.guest_phone_e164 },
      language: messageLanguageOf(row.guest_language),
      token,
      status: row.status,
      startMs,
      facts: {
        ...storeFacts(store),
        guestName: row.guest_name,
        startMs,
        partySize: row.party_size,
        courseNames: courses.map((course) => course.name),
        code: row.code,
        url: linkOf(token),
      },
    };
  }

  /** 支払いのお願いとキャンセル料。もう手続きの要らない行には null */
  async ofPayment(
    paymentId: string,
    kind: 'payment_request' | 'fee_charged',
  ): Promise<MessageSubject | null> {
    const payment = await this.transaction.db.payments.findUnique({
      where: { id: paymentId },
      select: {
        ref_id: true,
        status: true,
        amount_minor: true,
        captured_minor: true,
        currency: true,
      },
    });
    const isAsking = kind === 'payment_request';
    if (!payment) return null;
    if (isAsking && !AWAITING_GUEST.includes(payment.status)) return null;
    const subject = await this.ofReservation(payment.ref_id);
    if (!subject) return null;
    const amount = formatMoney(
      Number(isAsking ? payment.amount_minor : payment.captured_minor),
      payment.currency,
      subject.language,
    );
    if (!isAsking) {
      return { ...subject, facts: { ...subject.facts, amount } };
    }
    const { storeId } = subject.store;
    const token =
      (await issueGuestLink(this.transaction.db, storeId, 'p', paymentId)) ??
      payLinkToken(paymentId);
    return {
      ...subject,
      token,
      facts: { ...subject.facts, amount, url: linkOf(token, 'pay') },
    };
  }

  async ofWaiting(waitlistId: string): Promise<MessageSubject | null> {
    const { db } = this.transaction;
    const row = await db.waitlist.findUnique({ where: { id: waitlistId } });
    if (!row) return null;
    const store = await this.readStore(row.store_id);
    const token = await this.ensureToken('w', row, row.token_hash);
    const startMs = row.desired_from?.getTime() ?? null;
    return {
      store,
      contact: { email: row.guest_email, phoneE164: row.guest_phone_e164 },
      language: messageLanguageOf(row.guest_language),
      token,
      status: row.status,
      startMs,
      facts: {
        ...storeFacts(store),
        guestName: row.guest_name,
        startMs,
        partySize: row.party_size,
        courseNames: [],
        code: row.ticket_no === null ? null : String(row.ticket_no),
        url: linkOf(token),
        deadlineMs: row.offer_expires_at?.getTime() ?? null,
      },
    };
  }

  async render(
    subject: MessageSubject,
    kind: MessageKind,
    channel: MessageChannel,
  ): Promise<MessageText> {
    const { language, facts, store } = subject;
    const custom = await this.transaction.db.message_templates.findUnique({
      where: {
        store_id_kind_channel_language: {
          store_id: store.storeId,
          kind,
          channel,
          language,
        },
      },
      select: { subject: true, body: true },
    });
    return renderMessage(
      { kind, channel, language },
      messageVars(facts, language, channel),
      custom && { subject: custom.subject, body: custom.body ?? undefined },
    );
  }

  /**
   * 通知の URL に使う値を返す。SMS を 1 通に収めるため、メールも含めて短い形にそろえる。
   * 電話で受けた予約には、確認ページを開く値がまだ無いため、ここで登録する
   */
  private async ensureToken(
    kind: 'm' | 'w',
    { id, store_id: storeId }: { id: string; store_id: string },
    hash: string | null,
  ): Promise<string> {
    const { db } = this.transaction;
    const token = guestLinkToken(kind, id);
    if (hash === null) {
      const tokenHash = hashSecret(token);
      if (kind === 'm') {
        await db.reservations.updateMany({
          where: { id, manage_token_hash: null },
          data: { manage_token_hash: tokenHash },
        });
      } else {
        await db.waitlist.updateMany({
          where: { id, token_hash: null },
          data: { token_hash: tokenHash },
        });
      }
    }
    return (await issueGuestLink(db, storeId, kind, id)) ?? token;
  }
}

/** お客様の手続きを待っている支払い */
const AWAITING_GUEST: readonly string[] = ['pending', 'requires_action'];

const linkBase = () => env.GUEST_LINK_BASE_URL ?? env.BUSINESS_WEB_BASE_URL;
export const hasLinkBase = (): boolean => linkBase() !== undefined;
/** URL を作成できない環境では送信しない。「変更はこちら」の下に URL の無いメールを送らないため */
export function linkOf(token: string, page: 'm' | 'pay' = 'm'): string {
  const base = linkBase();
  if (!base) throw unavailable('NOT_CONFIGURED');
  return new URL(`/${page}/${token}`, base).toString();
}
/** 見本の URL。実際の通知と同じ長さにして、文字数と通数を実際と一致させる */
export const sampleLink = (): string =>
  linkOf(`m${'0'.repeat(LINK_CODE_LENGTH)}`);
const storeFacts = (store: MessageStore) => ({
  storeName: store.name,
  storePhone: store.phone,
  storeAddress: store.address,
  timeZone: store.timeZone,
});

/** コースの行も «変更» に数えるための指紋の材料 */
export async function readContents(tx: Tx, reservationId: string) {
  const [row, courses] = await Promise.all([
    tx.reservations.findUnique({
      where: { id: reservationId },
      select: {
        id: true,
        store_id: true,
        status: true,
        source: true,
        start_at: true,
        party_size: true,
        guest_email: true,
        guest_phone_e164: true,
        guest_language: true,
        confirmed_at: true,
        cancelled_by: true,
        cancel_reason: true,
        created_at: true,
      },
    }),
    tx.reservation_courses.findMany({
      where: { reservation_id: reservationId },
      orderBy: { name: 'asc' },
      select: { name: true, quantity: true },
    }),
  ]);
  return row && { ...row, courses };
}
export type Contents = NonNullable<Awaited<ReturnType<typeof readContents>>>;
