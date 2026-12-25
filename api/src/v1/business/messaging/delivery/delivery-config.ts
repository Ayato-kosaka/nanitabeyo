import { createPrivateKey } from 'node:crypto';
import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import {
  MESSAGE_CHANNELS,
  type MessageChannel,
} from '@shared/domain/messaging';
import { z } from 'zod';
import { env } from '../../../../core/config/env';
import type { VonageAccount } from '../../voice/phone/vonage';

export type EmailAccount = {
  apiKey: string;
  /** 送信元のアドレス。送信サービスで認証したドメインのもの */
  from: string;
  webhookSecret: string;
  origin: string;
};
export type SmsAccount = {
  vonage: VonageAccount;
  /** 送信元の番号または英数字の名称 */
  from: string;
  signatureSecret: string;
  /** 到達結果の通知先 */
  webhookUrl: string;
};
type Problems = Partial<Record<MessageChannel, string[]>>;
type Source = Partial<
  Pick<
    typeof env,
    | 'API_NODE_ENV'
    | 'BUSINESS_WEB_BASE_URL'
    | 'CLOUD_RUN_URL'
    | 'GUEST_LINK_BASE_URL'
    | 'MESSAGE_ALLOWED_RECIPIENTS'
    | 'MESSAGE_EMAIL_FROM'
    | 'RESEND_API_KEY'
    | 'RESEND_WEBHOOK_SECRET'
    | 'SMS_VONAGE_APPLICATION_ID'
    | 'SMS_VONAGE_FROM'
    | 'SMS_VONAGE_PRIVATE_KEY_BASE64'
    | 'SMS_VONAGE_SIGNATURE_SECRET'
  >
>;

/** 経路ごとに必要な環境変数と、値の形。1 つでも不足または誤りがあれば、その経路は練習用のままにする */
const REQUIRED: Record<
  MessageChannel,
  Partial<Record<keyof Source, (value: string) => boolean>>
> = {
  email: {
    RESEND_API_KEY: (value) => /^\S+$/.test(value),
    MESSAGE_EMAIL_FROM: (value) => z.string().email().safeParse(value).success,
    RESEND_WEBHOOK_SECRET: (value) =>
      /^whsec_[A-Za-z0-9+/]{16,}={0,2}$/.test(value),
  },
  sms: {
    SMS_VONAGE_APPLICATION_ID: (value) => /^[0-9a-f-]{36}$/i.test(value),
    SMS_VONAGE_PRIVATE_KEY_BASE64: isPrivateKey,
    // 国際番号（+ の有無は問わない）か、英数字 11 字までの名称
    SMS_VONAGE_FROM: (value) =>
      /^(\+?[1-9]\d{4,14}|[A-Za-z0-9 ]{1,11})$/.test(value),
    SMS_VONAGE_SIGNATURE_SECRET: (value) => value.length >= 16,
  },
};
/** 経路によらず必要なもの。URL を作成できないと、確認ページの URL の無い通知になる */
const COMMON = ['BUSINESS_WEB_BASE_URL', 'CLOUD_RUN_URL'] as const;

/**
 * #2267 メール・SMS を実際に送信するための設定。
 *
 * 【設計】必要な変数がすべてそろった経路だけを有効にする。到達結果の署名の秘密も必須とするのは、不達が分からないまま
 * 送信だけが動くと、お客様に届いていない予約を店舗が把握できないため。
 */
@Injectable()
export class DeliveryConfig implements OnModuleInit {
  private readonly logger = new Logger(DeliveryConfig.name);
  readonly email: EmailAccount | null;
  readonly sms: SmsAccount | null;
  /** 実際に送信してよい宛先。null は限定しない（本番だけ） */
  readonly allowed: readonly string[] | null;
  /** 経路ごとの、不足または形の誤っている環境変数の名前。すべて未設定の経路は含めない */
  readonly problems: Problems;

  constructor() {
    const { email, sms, allowed, problems } = readDeliveryConfig(env);
    this.email = email;
    this.sms = sms;
    this.allowed = allowed;
    this.problems = problems;
  }

  /** 設定の状態を起動時のログに出す。値は出さない */
  onModuleInit(): void {
    const states = MESSAGE_CHANNELS.map((channel) => {
      const problems = this.problems[channel];
      if (this[channel]) return `${channel}=live`;
      return problems
        ? `${channel}=practice(${problems.join(',')})`
        : `${channel}=practice`;
    });
    const isLive = this.email !== null || this.sms !== null;
    const scope = !isLive
      ? ''
      : this.allowed === null
        ? ' recipients=all'
        : ` recipients=limited(${this.allowed.length})`;
    const text = `MESSAGE_DELIVERY ${states.join(' ')}${scope}`;
    if (Object.keys(this.problems).length > 0) this.logger.error(text);
    else this.logger.log(text);
  }
}

export function readDeliveryConfig(source: Source) {
  const problems: Problems = {};
  const isReady = (channel: MessageChannel): boolean => {
    const names = Object.keys(REQUIRED[channel]) as (keyof Source)[];
    // 契約していない経路。不足ではない
    if (names.every((name) => !source[name])) return false;
    const wrong = [
      ...names.filter((name) => !REQUIRED[channel][name]!(source[name] ?? '')),
      ...COMMON.filter((name) => !source[name]),
    ];
    if (wrong.length > 0) problems[channel] = wrong;
    return wrong.length === 0;
  };
  const email: EmailAccount | null = isReady('email')
    ? {
        apiKey: source.RESEND_API_KEY!,
        from: source.MESSAGE_EMAIL_FROM!,
        webhookSecret: source.RESEND_WEBHOOK_SECRET!,
        origin: 'https://api.resend.com',
      }
    : null;
  const sms: SmsAccount | null = isReady('sms')
    ? {
        vonage: {
          applicationId: source.SMS_VONAGE_APPLICATION_ID!,
          privateKeyPem: decode(source.SMS_VONAGE_PRIVATE_KEY_BASE64!),
          origin: 'https://api.nexmo.com',
        },
        from: source.SMS_VONAGE_FROM!.replace(/^\+/, ''),
        signatureSecret: source.SMS_VONAGE_SIGNATURE_SECRET!,
        webhookUrl: new URL(
          '/v1/webhooks/messages/vonage',
          source.CLOUD_RUN_URL,
        ).toString(),
      }
    : null;
  const list = (source.MESSAGE_ALLOWED_RECIPIENTS ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const isOpen = source.API_NODE_ENV === 'production' && list.length === 0;
  return { email, sms, allowed: isOpen ? null : list, problems };
}

/** 許可した宛先か。`@example.com` は、そのドメインのすべてのアドレス */
export function isAllowedRecipient(
  allowed: readonly string[] | null,
  to: string,
): boolean {
  if (allowed === null) return true;
  const address = to.toLowerCase();
  const domain = address.includes('@')
    ? address.slice(address.lastIndexOf('@'))
    : null;
  return allowed.some((entry) => entry === address || entry === domain);
}

const decode = (base64: string) =>
  Buffer.from(base64, 'base64').toString('utf8');
function isPrivateKey(base64: string): boolean {
  try {
    return createPrivateKey(decode(base64)).asymmetricKeyType === 'rsa';
  } catch {
    return false;
  }
}
