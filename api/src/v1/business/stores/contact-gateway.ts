import { Injectable } from '@nestjs/common';

/**
 * #2194 店へ番号を届ける、ただ 1 つの差し替え箇所（自動音声の電話・SMS・メール）。
 *
 * 【設計】電話と SMS の送り先がまだ決まっていないので、送らずに `isMock` と答える。
 * 画面は «お試し» と番号を出して先へ進めるが、番号が合っても «本当にその店の電話に出た» 証拠には
 * ならない。だから本番では、模擬のうちは運営が確かめる（`VerificationService.confirmCode`）。
 * 送り先が決まったら、このクラスの中だけを替えて `isMock` を false にする。
 */
@Injectable()
export class ContactGateway {
  readonly isMock: boolean = true;

  /** 店の電話に自動でかけ、6 桁を 2 回読み上げる */
  async callCode(_phone: string, _code: string): Promise<void> {}

  async textCode(_phone: string, _code: string): Promise<void> {}

  async mailCode(_email: string, _code: string): Promise<void> {}
}
