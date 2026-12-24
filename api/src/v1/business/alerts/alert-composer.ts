import { Injectable } from '@nestjs/common';
import {
  alertPath,
  type AlertEvent,
  type AlertParams,
  type AlertText,
  alertText,
  ruleOf,
  surnameOf,
} from '@shared/domain/alerts';
import type { InboxKind } from '@shared/domain/ledger/types';
import { env } from '../../../core/config/env';
import { BusinessTransaction, unavailable } from '../../../core/business';
import { STORE_NAME, storeNameOf } from '../stores/store-name';

export type AlertPayload = AlertParams & {
  threadId?: string;
  reservationId?: string | null;
  kind?: InboxKind;
  serviceDate?: string;
};
export type AlertSubject = {
  event: AlertEvent;
  storeId: string | null;
  payload: AlertPayload;
};
export type AlertMail = { subject: string; body: string };

const DAILY_MAX = 100;
const FOOTER =
  '通知の種類と宛先は、設定の「通知」で変更できます。このメールには返信できません。';
/** 受付箱の種類ごとの見出し */
const RESERVATION_TITLES: Partial<Record<InboxKind, string>> = {
  new: '新しい予約が入りました',
  request: '承認待ちの予約があります',
  changed: '予約が変更されました',
  cancelled: '予約がキャンセルされました',
  overlap: '卓が重複している予約があります',
  duplicate: '同じお客様の予約が重複している可能性があります',
};
const STORE_TEXTS: Partial<Record<AlertEvent, AlertText>> = {
  'message.failed': {
    title: 'お客様への連絡が送信できませんでした',
    body: '受付箱で内容をご確認のうえ、お電話でご連絡ください。',
  },
  'device.offline': {
    title: '店舗の端末がインターネットに接続されていません',
    body: '端末の接続をご確認ください。接続が回復するまで、ネット予約の受付数を制限しています。',
  },
  'payment.attention': {
    title: '確認が必要なお支払いがあります',
    body: '受付箱で内容をご確認ください。',
  },
  'voice.call': {
    title: '折り返しが必要な電話があります',
    body: '受付箱で内容をご確認ください。',
  },
  'channel.attention': {
    title: 'グルメサイト・レジとの連携に、確認が必要な項目があります',
    body: '受付箱で内容をご確認ください。確認が済むまで、予約や空席が一致していない場合があります。',
  },
  'info.correction': {
    title: '店舗の情報について、修正のご提案が届いています',
    body: '受付箱で内容をご確認ください。',
  },
};

/**
 * #2194 店舗の担当者へのメールの文。送る直前に、その時点の予約から作る。
 *
 * 【設計】お客様の電話番号・メール・フルネーム・アレルギー・要望は書かない。
 * メールは転送され、店舗の共用の受信箱に残る。詳しい内容は、ログインして見てもらう。
 */
@Injectable()
export class AlertComposer {
  constructor(private readonly transaction: BusinessTransaction) {}

  /** もう知らせる意味が無くなったもの（予約が消された・過ぎた）は null */
  async compose(subject: AlertSubject): Promise<AlertMail | null> {
    const { event, storeId, payload } = subject;
    if (ruleOf(event).to !== 'store') {
      const store = storeId ? await this.storeOf(storeId) : null;
      const params = { storeName: store?.name, ...payload };
      const text = alertText(event, params);
      return this.mail(text, alertPath(event, storeId, params), store?.name);
    }
    if (!storeId) return null;
    if (event === 'reservation.daily_list') {
      return this.dailyList(storeId, payload.serviceDate ?? '');
    }
    const store = await this.storeOf(storeId);
    const path = `/app/${storeId}/inbox`;
    const fixed = STORE_TEXTS[event];
    if (fixed) return this.mail(fixed, path, store.name);
    const reservation = payload.reservationId
      ? await this.reservationOf(storeId, payload.reservationId)
      : null;
    if (!reservation || reservation.status === 'deleted') return null;
    if (reservation.start_at.getTime() < Date.now() - 60 * 60_000) return null;
    const kind =
      reservation.status === 'cancelled' ? 'cancelled' : payload.kind;
    return this.mail(
      {
        title: RESERVATION_TITLES[kind ?? 'new'] ?? '予約の確認が必要です',
        body: [
          whenText(reservation.start_at, store.timezone, true),
          `${reservation.party_size}名`,
          nameText(reservation.guest_name),
          kind === 'request'
            ? '期限までに、承認またはお断りしてください。'
            : '',
        ]
          .filter(Boolean)
          .join('\n'),
      },
      path,
      store.name,
    );
  }

  private async dailyList(
    storeId: string,
    serviceDate: string,
  ): Promise<AlertMail> {
    const store = await this.storeOf(storeId);
    const rows = await this.transaction.db.reservations.findMany({
      where: {
        store_id: storeId,
        service_date: new Date(serviceDate),
        status: { in: ['confirmed', 'requested', 'seated'] },
      },
      orderBy: [{ start_at: 'asc' }, { id: 'asc' }],
      select: { start_at: true, party_size: true, guest_name: true },
    });
    const people = rows.reduce((sum, row) => sum + row.party_size, 0);
    const lines = rows
      .slice(0, DAILY_MAX)
      .map((row) =>
        [
          whenText(row.start_at, store.timezone, false),
          `${row.party_size}名`,
          nameText(row.guest_name),
        ]
          .filter(Boolean)
          .join('　'),
      );
    if (rows.length > DAILY_MAX)
      lines.push(`ほか ${rows.length - DAILY_MAX}件`);
    const [, month, day] = serviceDate.split('-').map(Number);
    return this.mail(
      {
        title: `${month}月${day}日の予約 ${rows.length}件・${people}名`,
        body: rows.length > 0 ? lines.join('\n') : '予約はまだありません。',
      },
      `/app/${storeId}/ledger`,
      store.name,
    );
  }

  private mail(
    { title, body }: AlertText,
    path: string,
    storeName?: string,
  ): AlertMail {
    if (!env.BUSINESS_WEB_BASE_URL) throw unavailable('NOT_CONFIGURED');
    const url = new URL(path, env.BUSINESS_WEB_BASE_URL).toString();
    return {
      subject: storeName ? `【${storeName}】${title}` : title,
      body: [title, body, `画面で確認する\n${url}`, FOOTER]
        .filter(Boolean)
        .join('\n\n'),
    };
  }

  private async storeOf(id: string) {
    const { timezone, ...row } =
      await this.transaction.db.stores.findUniqueOrThrow({
        where: { id },
        select: { ...STORE_NAME, timezone: true },
      });
    return { name: storeNameOf(row), timezone };
  }

  private reservationOf(storeId: string, id: string) {
    return this.transaction.db.reservations.findFirst({
      where: { id, store_id: storeId },
      select: {
        status: true,
        start_at: true,
        party_size: true,
        guest_name: true,
      },
    });
  }
}

const nameText = (name: string | null) => {
  const surname = surnameOf(name);
  return surname ? `${surname}様` : '';
};
const whenText = (at: Date, timeZone: string, hasDate: boolean) =>
  new Intl.DateTimeFormat('ja-JP', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...(hasDate ? { month: 'long', day: 'numeric', weekday: 'short' } : {}),
  }).format(at);
