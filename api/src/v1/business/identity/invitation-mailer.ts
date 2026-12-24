import { Injectable } from '@nestjs/common';

export type InvitationMail = {
  to: string;
  organizationName: string;
  inviterName: string | null;
  /** 画面のアドレスの続き（`/invite/<合言葉>`）。⚠️ 記録に残さない */
  path: string;
  expiresAt: Date;
};

/**
 * #2194 招待のメールの差し替え口。ここだけを本物の送信に替える。
 *
 * 【設計】送り先のサービスがまだ決まっていないので、送らずに practice と答える。
 * 画面は «お試し» と出し、招いた人がリンクを写して渡す。送ったふりをしない。
 */
@Injectable()
export class InvitationMailer {
  readonly send: (mail: InvitationMail) => Promise<'sent' | 'practice'> = () =>
    Promise.resolve('practice');
}
