import {
  MESSAGE_CHANNELS,
  type MessageChannel,
} from '@shared/domain/messaging';
import {
  MessageSender,
  type OutgoingMessage,
  type PracticeSender,
  type SentMessage,
} from '../message-sender';
import { type DeliveryConfig, isAllowedRecipient } from './delivery-config';
import { sendByResend } from './resend';
import { sendByVonage } from './vonage-sms';

/**
 * #2267 設定のある経路と許可した宛先だけを実際に送信し、ほかは練習用の送信にする。
 * メールだけ・SMS だけの契約でも動作する
 */
export class RoutedSender extends MessageSender {
  constructor(
    private readonly config: DeliveryConfig,
    private readonly practice: PracticeSender,
  ) {
    super();
  }

  get practiceChannels(): readonly MessageChannel[] {
    return MESSAGE_CHANNELS.filter((channel) => !this.config[channel]);
  }

  isPracticeTo(channel: MessageChannel, to: string): boolean {
    return (
      !this.config[channel] || !isAllowedRecipient(this.config.allowed, to)
    );
  }

  send(message: OutgoingMessage): Promise<SentMessage> {
    const { email, sms } = this.config;
    if (this.isPracticeTo(message.channel, message.to)) {
      return this.practice.send(message);
    }
    return message.channel === 'email'
      ? sendByResend(email!, message)
      : sendByVonage(sms!, message);
  }
}

/** 実際に送信する経路または宛先が 1 つも無ければ、練習用の送信をそのまま使う */
export const chooseSender = (
  config: DeliveryConfig,
  practice: PracticeSender,
): MessageSender => {
  const isLive =
    (config.email !== null || config.sms !== null) &&
    config.allowed?.length !== 0;
  return isLive ? new RoutedSender(config, practice) : practice;
};
