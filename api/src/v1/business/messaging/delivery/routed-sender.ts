import { Logger } from '@nestjs/common';
import {
  MessageRefused,
  MessageSender,
  type OutgoingMessage,
  type PracticeSender,
  type SentMessage,
} from '../message-sender';
import { type DeliveryConfig, isAllowedRecipient } from './delivery-config';
import { sendByResend } from './resend';

/**
 * #2267 許可した宛先だけを実際に送信する。
 *
 * 【設計】送信できない宛先の扱いは、環境で分ける。開発環境と練習用の店舗では、お試しの送信にする。
 * 本番の店舗では、送信できなかったものとして断る。お試しの送信は「送信済み」と記録されるため、本番で使うと、
 * 届いていないお客様への電話を店舗に案内できない。
 */
export class RoutedSender extends MessageSender {
  private readonly logger = new Logger(RoutedSender.name);

  constructor(
    private readonly config: Pick<
      DeliveryConfig,
      'email' | 'allowed' | 'isProduction'
    >,
    private readonly practice: PracticeSender,
  ) {
    super();
  }

  isPracticeFor(isDemo: boolean): boolean {
    const { email, allowed, isProduction } = this.config;
    const isOff = email === null || allowed?.length === 0;
    return isOff && (isDemo || !isProduction);
  }

  isPracticeTo(to: string, isDemo: boolean): boolean {
    const { email, allowed, isProduction } = this.config;
    const canSend = email !== null && isAllowedRecipient(allowed, to);
    return !canSend && (isDemo || !isProduction);
  }

  async send(message: OutgoingMessage): Promise<SentMessage> {
    const { email, allowed } = this.config;
    if (this.isPracticeTo(message.to, message.isDemo)) {
      return this.practice.send(message);
    }
    if (email !== null && isAllowedRecipient(allowed, message.to)) {
      return sendByResend(email, message);
    }
    // 宛先はログに出さない
    this.logger.error(
      `MESSAGE_NOT_SENT ${message.id} ${email === null ? 'not_configured' : 'recipient_not_allowed'}`,
    );
    throw new MessageRefused('provider_refused');
  }
}

/** 本番以外で、メールの設定が無いか、許可した宛先が 1 つも無ければ、お試しの送信をそのまま使う */
export const chooseSender = (
  config: DeliveryConfig,
  practice: PracticeSender,
): MessageSender =>
  config.isProduction || (config.email && config.allowed?.length !== 0)
    ? new RoutedSender(config, practice)
    : practice;
