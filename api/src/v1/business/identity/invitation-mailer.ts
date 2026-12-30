import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { InvitationSent } from '@shared/contracts/identity';
import { env } from '../../../core/config/env';
import {
  MessageRefused,
  MessageSender,
  SendFailed,
} from '../messaging/message-sender';

export type InvitationMail = {
  organizationId: string;
  to: string;
  organizationName: string;
  inviterName: string | null;
  /** 画面のアドレスの続き（`/invite/<トークン>`）。⚠️ 記録に残さない */
  path: string;
  expiresAt: Date;
};

const DAY_MS = 86_400_000;
/** 名前は会社の担当者が入力する。件名と本文の行を増やせないように、1 行にする */
const oneLine = (name: string) => name.replace(/[\s\p{Cc}]+/gu, ' ').trim();

/**
 * #2267 招待メールの送信。お客様への通知と同じ送信サービスを使う。
 *
 * 【設計】招待は、メールを送信できなくても成立する。送信の失敗を招待の失敗にせず、招待した人に、画面のリンクを
 * コピーして本人へ渡すように案内する（InvitationLink.tsx）。
 */
@Injectable()
export class InvitationMailer {
  private readonly logger = new Logger(InvitationMailer.name);

  constructor(private readonly sender: MessageSender) {}

  async send(mail: InvitationMail): Promise<InvitationSent['delivery']> {
    // お試しの送信は本文を保持する。招待を受けられるリンクを残さないため、渡さない
    if (this.sender.isPracticeTo(mail.to, false)) return 'practice';
    try {
      await this.sender.send({
        // 送信サービスは、同じ番号の 2 回目を送信しない。再発行のたびにリンクが変わるため、毎回別の番号にする
        id: randomUUID(),
        storeId: mail.organizationId,
        channel: 'email',
        to: mail.to,
        fromName: 'なに食べよ',
        replyTo: null,
        ...invitationText(mail, Date.now()),
        isDemo: false,
      });
      return 'sent';
    } catch (error) {
      if (!(error instanceof MessageRefused || error instanceof SendFailed)) {
        throw error;
      }
      // 宛先とリンクはログに出さない
      this.logger.warn(`INVITATION_NOT_SENT ${error.message}`);
      return 'failed';
    }
  }
}

export function invitationText(mail: InvitationMail, nowMs: number) {
  const organization = oneLine(mail.organizationName);
  const inviter = mail.inviterName && oneLine(mail.inviterName);
  const days = Math.round((mail.expiresAt.getTime() - nowMs) / DAY_MS);
  return {
    subject: `「${organization}」のメンバーに招待されました`,
    body: [
      inviter
        ? `${inviter}さんが、あなたを「${organization}」のメンバーに招待しました。`
        : `「${organization}」のメンバーに招待されました。`,
      `次のリンクを開き、招待の内容を確認して参加してください。\n${env.BUSINESS_WEB_BASE_URL ?? ''}${mail.path}`,
      `リンクの有効期限は、送信から${days}日間です。`,
      'お心当たりがない場合は、このメールを破棄してください。このメールには返信できません。',
    ].join('\n\n'),
  };
}
