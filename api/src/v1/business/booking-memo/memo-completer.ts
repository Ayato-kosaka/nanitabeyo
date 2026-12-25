import type { MemoCompletion } from '@shared/contracts/bookingMemo';
import type { CompletionRequest } from '@shared/domain/bookingMemo';
import { unavailable } from '../../../core/business';

/**
 * #2282 規則で読み取れなかった項目の補完。大規模言語モデルなどに接続するときは、これを実装して
 * booking-memo.module.ts で差し替える。接続先が無い間は、規則による読み取りだけで動作する。
 *
 * 【設計】届く文は、端末で氏名と電話番号を伏せたもの。返した値は画面で必ず «要確認» になる。
 */
export abstract class MemoCompleter {
  abstract readonly isAvailable: boolean;
  abstract complete(request: CompletionRequest): Promise<MemoCompletion>;
}

export class NoMemoCompleter extends MemoCompleter {
  readonly isAvailable = false;
  complete(): Promise<never> {
    return Promise.reject(unavailable('NOT_CONFIGURED'));
  }
}
