import {
  MessageSender,
  type OutgoingMessage,
  type PracticeSender,
  type SentMessage,
} from '../message-sender';
import {
  type DeliveryConfig,
  type EmailAccount,
  isAllowedRecipient,
} from './delivery-config';
import { sendByResend } from './resend';

/** #2267 許可した宛先だけを実際に送信し、ほかは練習用の送信にする */
export class RoutedSender extends MessageSender {
  readonly isPractice = false;

  constructor(
    private readonly email: EmailAccount,
    private readonly allowed: DeliveryConfig['allowed'],
    private readonly practice: PracticeSender,
  ) {
    super();
  }

  isPracticeTo(to: string): boolean {
    return !isAllowedRecipient(this.allowed, to);
  }

  send(message: OutgoingMessage): Promise<SentMessage> {
    return this.isPracticeTo(message.to)
      ? this.practice.send(message)
      : sendByResend(this.email, message);
  }
}

/** メールの設定が無いか、許可した宛先が 1 つも無ければ、練習用の送信をそのまま使う */
export const chooseSender = (
  { email, allowed }: DeliveryConfig,
  practice: PracticeSender,
): MessageSender =>
  email && allowed?.length !== 0
    ? new RoutedSender(email, allowed, practice)
    : practice;
