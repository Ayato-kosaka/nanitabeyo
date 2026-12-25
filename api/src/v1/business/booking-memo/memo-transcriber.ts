import type { BookingMemoSupport } from '@shared/contracts/bookingMemo';
import { SAMPLE_TRANSCRIPT } from '@shared/domain/bookingMemo';
import { unavailable } from '../../../core/business';
import type { env } from '../../../core/config/env';

/**
 * #2282 録音から文字への変換。接続先を差し替える箇所はここだけ。
 *
 * 【設計】録音も変換した文も、保存・記録しない。例外の文面にも入れない（お客様の氏名と電話番号を含む）。
 */
export abstract class MemoTranscriber {
  abstract readonly kind: BookingMemoSupport['recording'];
  /** 聞き取れなければ空文字を返す */
  abstract transcribe(recording: Buffer, type: string): Promise<string>;
}

class NoMemoTranscriber extends MemoTranscriber {
  readonly kind = 'off';
  transcribe(): Promise<never> {
    return Promise.reject(unavailable('NOT_CONFIGURED'));
  }
}

/** 押してすぐ止めた録音。聞き取れなかったときの画面を、見本でも確認できるようにする */
const TOO_SHORT_BYTES = 4_000;

class SampleMemoTranscriber extends MemoTranscriber {
  readonly kind = 'sample';
  transcribe(recording: Buffer): Promise<string> {
    return Promise.resolve(
      recording.length < TOO_SHORT_BYTES ? '' : SAMPLE_TRANSCRIPT,
    );
  }
}

/** 本番では、設定に誤りがあっても見本の結果を返さない。実在しない予約が登録されてしまうため */
export const chooseTranscriber = (
  settings: Pick<typeof env, 'API_NODE_ENV' | 'BOOKING_MEMO_TRANSCRIBER'>,
): MemoTranscriber =>
  settings.BOOKING_MEMO_TRANSCRIBER === 'sample' &&
  settings.API_NODE_ENV !== 'production'
    ? new SampleMemoTranscriber()
    : new NoMemoTranscriber();
