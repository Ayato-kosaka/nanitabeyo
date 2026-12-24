import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type {
  MessageError,
  PracticeMessage,
} from '@shared/contracts/messaging';
import type { MessageChannel } from '@shared/domain/messaging';

/** 客へ届ける 1 通 */
export type OutgoingMessage = {
  /** 冪等の鍵。同じ id で 2 度呼ばれうる（送った直後に台が落ちたとき）。送信の会社へそのまま渡す */
  id: string;
  storeId: string;
  channel: MessageChannel;
  to: string;
  /** 差出人の名前 */
  fromName: string;
  /** 客が返信したときに届く先 */
  replyTo: string | null;
  subject: string | null;
  body: string;
};
export type SentMessage = {
  providerId: string | null;
  cost?: { milli: number; currency: string };
};
/** 送り直しても通らない（宛先が無い・受け取りを止められている）。ほかの例外は、時間を置いて送り直す */
export class MessageRefused extends Error {
  constructor(readonly reason: MessageError) {
    super(reason);
  }
}

/**
 * #2194 メール・SMS の差し替え口。送信の会社が決まったら、これを継いだクラスを 1 つ書いて
 * messaging.module.ts で入れ替える（ほかは直さない）。
 */
export abstract class MessageSender {
  /** 本物を送っていない。画面に «お試し» と出す */
  abstract readonly isPractice: boolean;
  abstract send(message: OutgoingMessage): Promise<SentMessage>;
}

/** 箱に入れておく数。古いものから捨てる */
const BOX_SIZE = 200;

/**
 * 送ったつもりの箱。本文にも宛先にも客の情報と予約の鍵が入るので、DB にもログにも書かず、
 * この 1 台の中にだけ持つ（立て直すと消える）。中を見る口は運営だけが開ける。
 */
@Injectable()
export class PracticeSender extends MessageSender {
  readonly isPractice = true;
  private readonly box: PracticeMessage[] = [];

  send(message: OutgoingMessage): Promise<SentMessage> {
    // 見本の壊れ方。画面で «送れなかった» を起こして確かめられるように
    if (message.to.endsWith('@bounce.example.com')) {
      throw new MessageRefused('address_unknown');
    }
    const { fromName: _from, ...kept } = message;
    this.box.unshift({ ...kept, sentMs: Date.now() });
    this.box.length = Math.min(this.box.length, BOX_SIZE);
    return Promise.resolve({ providerId: `practice-${randomUUID()}` });
  }

  read(storeId: string | null): readonly PracticeMessage[] {
    return this.box.filter((mail) => !storeId || mail.storeId === storeId);
  }
}
