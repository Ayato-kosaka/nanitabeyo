import { Injectable } from '@nestjs/common';

/**
 * #2194 «台帳が変わった» の合図。受け取った端末は GET /changes を呼ぶ。
 *
 * 【設計】合図には店の ID と番号しか載せない（中身を載せると、権限の判定と個人情報の扱いが 2 か所になる）。
 * 既定は何もしない。端末は合図が無くても一定の間隔で取りに来る。Realtime などを使うときは、
 * このクラスを継承した物を LedgerCoreModule の provider で差し替える。
 */
@Injectable()
export class LedgerSignal {
  changed(_storeId: string, _seq: number): Promise<void> {
    return Promise.resolve();
  }
}
