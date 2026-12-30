import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type {
  MessageError,
  PracticeMessage,
} from '@shared/contracts/messaging';
import {
  MESSAGE_CHANNELS,
  type MessageChannel,
} from '@shared/domain/messaging';
import { unavailable, unprocessable } from '../../../core/business';

/** お客様または店舗の担当者へ送る 1 通 */
export type OutgoingMessage = {
  /** 冪等の鍵。同じ id で 2 度呼び出されることがある（送信の直後に処理が中断した場合）。送信サービスへそのまま渡す */
  id: string;
  storeId: string;
  channel: MessageChannel;
  to: string;
  /** 差出人の名前 */
  fromName: string;
  /** お客様が返信したときの宛先 */
  replyTo: string | null;
  subject: string | null;
  body: string;
};
export type SentMessage = {
  providerId: string | null;
  cost?: { milli: number; currency: string };
};
/** 再度送信しても成功しない失敗（宛先が無い・受信を拒否されている・契約や設定の誤り） */
export class MessageRefused extends Error {
  constructor(readonly reason: MessageError) {
    super(reason);
  }
}
/** 送信サービスが受け付けていないことが確実な、一時的な失敗。時間を置いて、もう一度送信する */
export class SendFailed extends Error {
  /**
   * @param code 失敗の記録に残る。宛先・本文・相手の返答の文を入れない
   * @param retryAfterSeconds 送信サービスが指定した待ち時間。無ければ、失敗の回数に応じて延ばす
   */
  constructor(
    code: string,
    readonly retryAfterSeconds: number | null = null,
  ) {
    super(code);
    this.name = code;
  }
}
/**
 * 送信サービスが受け付けたかどうかを確認できない（時間切れ・応答の途中の切断）。
 * 同じ依頼の 2 回目を無視させる方法が無い SMS だけが使う。もう一度送信すると 2 通届くことがある
 */
export class SendUncertain extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = code;
  }
}

/** 画面の操作の中で 1 通を送信する（テスト送信・宛先の確認）。失敗は、画面が理由を表示できる形で返す */
export async function sendForScreen(
  sender: MessageSender,
  message: OutgoingMessage,
): Promise<void> {
  try {
    await sender.send(message);
  } catch (error) {
    if (error instanceof MessageRefused) {
      throw unprocessable('MESSAGE_REFUSED', undefined, {
        reason: error.reason,
      });
    }
    if (error instanceof SendFailed || error instanceof SendUncertain) {
      new Logger(MessageSender.name).warn(`MESSAGE_SEND_FAILED ${error.name}`);
      throw unavailable('SERVICE_UNAVAILABLE');
    }
    throw error;
  }
}

/** 実際には送信しなかった 1 通の、送信の記録の番号（booking.messages.provider_id）の先頭 */
const PRACTICE_PREFIX = 'practice-';
export const isPracticeId = (providerId: string | null): boolean =>
  providerId?.startsWith(PRACTICE_PREFIX) ?? false;

/** #2194 メール・SMS の送信。実際に送信する実装は delivery/ にある */
export abstract class MessageSender {
  /** 実際には送信しない経路。契約と設定の済んだ経路だけが外れる */
  abstract readonly practiceChannels: readonly MessageChannel[];
  /** この宛先へは実際に送信しない（経路の設定が無い・開発環境で許可していない宛先） */
  abstract isPracticeTo(channel: MessageChannel, to: string): boolean;
  abstract send(message: OutgoingMessage): Promise<SentMessage>;

  /** 実際に送信する経路が 1 つも無い */
  get isPractice(): boolean {
    return this.practiceChannels.length === MESSAGE_CHANNELS.length;
  }
  /** メールアドレスと携帯電話の両方があるときの経路。SMS だけを契約した環境では SMS */
  get preferredChannel(): MessageChannel {
    const isSmsOnly =
      this.practiceChannels.includes('email') && !this.isPractice;
    return isSmsOnly ? 'sms' : 'email';
  }
}

/** 保持する件数。古いものから捨てる */
const BOX_SIZE = 200;

/**
 * 練習用の送信。実際には送信せず、内容を保持する。本文と宛先にはお客様の情報と予約の URL が入るため、
 * DB にもログにも書かず、この 1 台のメモリーにだけ保持する（再起動で消える）。参照できるのは運営だけ。
 */
@Injectable()
export class PracticeSender extends MessageSender {
  readonly practiceChannels = MESSAGE_CHANNELS;
  private readonly box: PracticeMessage[] = [];

  isPracticeTo(): boolean {
    return true;
  }

  send(message: OutgoingMessage): Promise<SentMessage> {
    // 失敗の見本。送信できなかった場合の画面を確認できるようにする
    if (message.to.endsWith('@bounce.example.com')) {
      throw new MessageRefused('address_unknown');
    }
    const { fromName: _from, ...kept } = message;
    this.box.unshift({ ...kept, sentMs: Date.now() });
    this.box.length = Math.min(this.box.length, BOX_SIZE);
    return Promise.resolve({ providerId: `${PRACTICE_PREFIX}${randomUUID()}` });
  }

  read(storeId: string | null): readonly PracticeMessage[] {
    return this.box.filter((mail) => !storeId || mail.storeId === storeId);
  }
}
