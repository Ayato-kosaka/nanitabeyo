import { Injectable } from '@nestjs/common';
import {
  type BookingMemoSupport,
  MAX_COMPLETIONS_PER_DAY,
  MAX_RECORDING_BYTES,
  MAX_TRANSCRIPTIONS_PER_DAY,
  type MemoCompletion,
  type MemoTranscription,
  RECORDING_TYPES,
} from '@shared/contracts/bookingMemo';
import type { CompletionRequest } from '@shared/domain/bookingMemo';
import type { Request } from 'express';
import {
  type StoreContext,
  unavailable,
  unprocessable,
} from '../../../core/business';
import { readRawBody } from '../media/raw-body';
import { AssistantQuota } from '../menus/assistant/assistant-quota';
import { MemoCompleter } from './memo-completer';
import { MemoTranscriber } from './memo-transcriber';

/** #2282 録音の変換と、読み取りの補完。録音・文・結果のどれも保存しない */
@Injectable()
export class BookingMemoService {
  constructor(
    private readonly transcriber: MemoTranscriber,
    private readonly completer: MemoCompleter,
    private readonly quota: AssistantQuota,
  ) {}

  support(): BookingMemoSupport {
    return {
      recording: this.transcriber.kind,
      hasCompletion: this.completer.isAvailable,
    };
  }

  async transcribe(
    store: StoreContext,
    request: Request,
  ): Promise<MemoTranscription> {
    // 接続先が無いときは、録音を受け取る前に断る
    if (this.transcriber.kind === 'off') throw unavailable('NOT_CONFIGURED');
    const recording = await readRawBody(request, {
      types: RECORDING_TYPES,
      maxBytes: MAX_RECORDING_BYTES,
      unreadable: 'RECORDING_UNREADABLE',
      tooLarge: 'RECORDING_TOO_LARGE',
    });
    if (recording.length === 0) throw unprocessable('RECORDING_UNREADABLE');
    await this.quota.take(
      store,
      'booking_memo.transcribed',
      MAX_TRANSCRIPTIONS_PER_DAY,
    );
    const type = String(request.headers['content-type']);
    return {
      text: await this.transcriber.transcribe(recording, type),
      isSample: this.transcriber.kind === 'sample',
    };
  }

  async complete(
    store: StoreContext,
    request: CompletionRequest,
  ): Promise<MemoCompletion> {
    if (!this.completer.isAvailable) throw unavailable('NOT_CONFIGURED');
    await this.quota.take(
      store,
      'booking_memo.completed',
      MAX_COMPLETIONS_PER_DAY,
    );
    return this.completer.complete(request);
  }
}
