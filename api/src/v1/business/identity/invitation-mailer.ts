import { Injectable } from '@nestjs/common';

export type InvitationMail = {
  to: string;
  organizationName: string;
  inviterName: string | null;
  /** 画面のアドレスの続き（`/invite/<トークン>`）。⚠️ 記録に残さない */
  path: string;
  expiresAt: Date;
};

/**
 * #2194 招待メールの送信処理。本番の送信サービスにつなぐときは、ここだけを差し替える。
 *
 * 【設計】送り先のサービスがまだ決まっていないので、送らずに practice と答える。
 * 画面には「お試し」と表示し、招待した人がリンクをコピーして渡す。送信したようには見せない。
 */
@Injectable()
export class InvitationMailer {
  readonly send: (mail: InvitationMail) => Promise<'sent' | 'practice'> = () =>
    Promise.resolve('practice');
}
