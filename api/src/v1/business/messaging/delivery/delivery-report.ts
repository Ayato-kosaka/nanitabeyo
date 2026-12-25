import type { MessageError } from '@shared/contracts/messaging';
import type { MessageChannel } from '@shared/domain/messaging';

/** 送信サービスから届いた、1 通の結果。サービスごとの違いは resend.ts と vonage-sms.ts で吸収する */
export type DeliveryReport = {
  channel: MessageChannel;
  messageId: string;
  storeId: string;
  providerId: string | null;
  /** 結果が出た時刻（送信サービスの記録） */
  atMs: number;
  status: 'sent' | 'delivered' | 'bounced' | 'complained' | 'failed';
  reason: MessageError | null;
  /** SMS の実際の通数 */
  segments?: number;
  cost?: { milli: number; currency: string };
};

/** 読み取れない時刻と未来の時刻は、受信した時刻とみなす */
export function eventTimeOf(text: string | undefined): number {
  const now = Date.now();
  const at = Date.parse(text ?? '');
  return Number.isNaN(at) ? now : Math.min(at, now);
}
