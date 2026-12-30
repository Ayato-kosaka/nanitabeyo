import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { z } from 'zod';
import { env } from '../../../../core/config/env';

export type EmailAccount = {
  apiKey: string;
  /** 送信元のアドレス。送信サービスで認証したドメインのもの */
  from: string;
  webhookSecret: string;
  origin: string;
};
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
  >
>;

/** 送信サービスの環境変数と、値の形。1 つでも不足または誤りがあれば、練習用のままにする */
const REQUIRED: Partial<Record<keyof Source, (value: string) => boolean>> = {
  RESEND_API_KEY: (value) => /^\S+$/.test(value),
  MESSAGE_EMAIL_FROM: (value) => z.string().email().safeParse(value).success,
  RESEND_WEBHOOK_SECRET: (value) =>
    /^whsec_[A-Za-z0-9+/]{16,}={0,2}$/.test(value),
};
/** 送信サービスの設定とは別に必要なもの。URL を作成できないと、確認ページの URL の無い通知になる */
const COMMON = ['BUSINESS_WEB_BASE_URL', 'CLOUD_RUN_URL'] as const;

/**
 * #2267 メールを実際に送信するための設定。
 *
 * 【設計】必要な変数がすべてそろったときだけを有効にする。到達結果の署名の秘密も必須とするのは、不達が分からないまま
 * 送信だけが動くと、お客様に届いていない予約を店舗が把握できないため。
 */
@Injectable()
export class DeliveryConfig implements OnModuleInit {
  private readonly logger = new Logger(DeliveryConfig.name);
  readonly email: EmailAccount | null;
  /** 実際に送信してよい宛先。null は限定しない（本番だけ） */
  readonly allowed: readonly string[] | null;
  /** 不足または形の誤っている環境変数の名前。すべて未設定の場合は空 */
  readonly problems: readonly string[];

  constructor() {
    const { email, allowed, problems } = readDeliveryConfig(env);
    this.email = email;
    this.allowed = allowed;
    this.problems = problems;
  }

  /** 設定の状態を起動時のログに出す。値は出さない */
  onModuleInit(): void {
    const { email, allowed, problems } = this;
    const recipients =
      allowed === null
        ? 'recipients=all'
        : `recipients=limited(${allowed.length})`;
    const state = email
      ? `live ${recipients}`
      : problems.length > 0
        ? `practice(${problems.join(',')})`
        : 'practice';
    const text = `MESSAGE_DELIVERY email=${state}`;
    if (problems.length > 0) this.logger.error(text);
    else this.logger.log(text);
  }
}

export function readDeliveryConfig(source: Source) {
  const names = Object.keys(REQUIRED) as (keyof Source)[];
  // すべて未設定の場合は、送信サービスを使わない環境であり、不足ではない
  const isUnused = names.every((name) => !source[name]);
  const problems = isUnused
    ? []
    : [
        ...names.filter((name) => !REQUIRED[name]!(source[name] ?? '')),
        ...COMMON.filter((name) => !source[name]),
      ];
  const email: EmailAccount | null =
    isUnused || problems.length > 0
      ? null
      : {
          apiKey: source.RESEND_API_KEY!,
          from: source.MESSAGE_EMAIL_FROM!,
          webhookSecret: source.RESEND_WEBHOOK_SECRET!,
          origin: 'https://api.resend.com',
        };
  const list = (source.MESSAGE_ALLOWED_RECIPIENTS ?? '')
    .split(',')
    .map((entry) => entry.trim().toLowerCase())
    .filter(Boolean);
  const isOpen = source.API_NODE_ENV === 'production' && list.length === 0;
  return { email, allowed: isOpen ? null : list, problems };
}

/** 許可した宛先か。`@example.com` は、そのドメインのすべてのアドレス */
export function isAllowedRecipient(
  allowed: readonly string[] | null,
  to: string,
): boolean {
  if (allowed === null) return true;
  const address = to.toLowerCase();
  const domain = address.slice(address.lastIndexOf('@'));
  return allowed.some((entry) => entry === address || entry === domain);
}
