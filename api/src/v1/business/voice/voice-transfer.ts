import { Injectable } from '@nestjs/common';

/**
 * #2194 店の人の電話につなぐ相手。
 *
 * 【設計】いまは電話の会社とつないでいないので、«つながった» と答えるだけで実際には鳴らさない。
 * 電話をつなぐときは、このクラスだけを差し替える（会話・台帳・画面は変えない）。
 */
@Injectable()
export class VoiceTransfer {
  /** 実際の電話ではない。画面に «お試し» と出す */
  readonly isMock = true;

  connect(_input: {
    callId: string;
    toPhoneE164: string;
  }): Promise<'connected' | 'no_answer'> {
    return Promise.resolve('connected');
  }
}
