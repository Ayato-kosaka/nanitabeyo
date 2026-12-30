import { Injectable } from '@nestjs/common';

/**
 * #2194 店舗の電話に自動音声で確認コードを伝える、ただ 1 つの差し替え箇所。
 *
 * #2267 【設計】発信する送信サービスの設定が無いため、`isReady` を false とし、電話による本人確認を画面と API の
 * 両方に出さない。選んでも電話がかからず、店舗が確認を完了できないためである。
 * 送信サービスを設定するときは、このクラスの中だけを替えて `isReady` を true、`isMock` を false にする。
 * `isMock` の間は、コードを画面に表示して手順を確認できる。ただし、店舗の電話に出た証拠にはならないため、
 * 本番では運営が確認する（`VerificationService.confirmCode`）。
 */
@Injectable()
export class ContactGateway {
  /** 電話による本人確認を提供できる */
  readonly isReady: boolean = false;
  readonly isMock: boolean = true;

  /** 店の電話に自動でかけ、6 桁を 2 回読み上げる */
  async callCode(_phone: string, _code: string): Promise<void> {}
}
