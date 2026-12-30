import { Injectable, Logger } from '@nestjs/common';
import { idSchema } from '@shared/contracts/common';
import type { MessageStatus } from '@shared/contracts/messaging';
import type { messages } from '../../../../../../shared/prisma/client';
import { BusinessTransaction, type Tx } from '../../../../core/business';
import { GuestCallRequests, mustReach } from '../guest-call-requests';
import type { DeliveryReport } from './delivery-report';

/**
 * 結果ごとの、上書きしてよい状態。
 *
 * 【設計】通知は、重複して届くことも、順序が逆転して届くこともある（到達の後に「送信済み」が届く、送信の記録より先に
 * 到達が届くなど）。後の段階の結果だけが前の段階を上書きする形にし、届く順序によらず最後の状態を同じにする。
 */
const BEFORE: Record<DeliveryReport['status'], readonly MessageStatus[]> = {
  sent: ['queued', 'failed'],
  failed: ['queued', 'sent'],
  delivered: ['queued', 'failed', 'sent'],
  bounced: ['queued', 'failed', 'sent', 'delivered'],
  complained: ['queued', 'failed', 'sent', 'delivered', 'bounced'],
};
/** お客様への通知以外（担当者への通知）の結果を受け取る。自分の送信したものなら true */
type OtherResults = (report: DeliveryReport) => Promise<boolean>;

/** #2267 送信サービスから届いた到達・不達・苦情を、通知の履歴に反映する */
@Injectable()
export class DeliveryResultsService {
  private readonly logger = new Logger(DeliveryResultsService.name);
  private readonly others: OtherResults[] = [];

  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly calls: GuestCallRequests,
  ) {}

  listen(handler: OtherResults): void {
    this.others.push(handler);
  }

  /** 該当する通知が無い結果（テスト送信・確認用コード・別の環境の送信）は、何もしない */
  async receive(report: DeliveryReport): Promise<void> {
    const isKnownForm = [report.messageId, report.storeId].every(
      (id) => idSchema.safeParse(id).success,
    );
    if (!isKnownForm) return;
    if (await this.apply(report)) return;
    for (const other of this.others) {
      if (await other(report)) return;
    }
  }

  private async apply(report: DeliveryReport): Promise<boolean> {
    const done = await this.transaction.run(async (tx) => {
      const row = await tx.messages.findUnique({
        where: { id: report.messageId },
      });
      if (!row) return null;
      return {
        row,
        seq: isSameMessage(row, report)
          ? await this.write(tx, row, report)
          : this.ignore(row, report),
      };
    });
    if (!done) return false;
    this.calls.announce(done.row.store_id, done.seq);
    return true;
  }

  private ignore(row: messages, report: DeliveryReport): null {
    this.logger.warn(
      `MESSAGE_RESULT_MISMATCH ${row.id} ${report.channel} ${report.status}`,
    );
    return null;
  }

  private async write(
    tx: Tx,
    row: messages,
    report: DeliveryReport,
  ): Promise<number | null> {
    const at = new Date(report.atMs);
    await tx.$executeRaw`
      UPDATE booking.messages SET provider_id = COALESCE(provider_id, ${report.providerId}),
        sent_at = COALESCE(sent_at, ${report.status === 'failed' ? null : at}::timestamptz),
        segments = COALESCE(${report.segments ?? null}::int, segments),
        cost_milli = COALESCE(${report.cost?.milli ?? null}::bigint, cost_milli),
        cost_currency = COALESCE(${report.cost?.currency ?? null}, cost_currency)
      WHERE id = ${row.id}::uuid`;
    if (report.segments && row.segments && report.segments !== row.segments) {
      // 当社の計算が、送信サービスの数え方と一致していない
      this.logger.error(
        `MESSAGE_SEGMENTS_MISMATCH ${row.id} counted=${row.segments} actual=${report.segments}`,
      );
    }
    const { count } = await tx.messages.updateMany({
      where: { id: row.id, status: { in: [...BEFORE[report.status]] } },
      data: {
        status: report.status,
        error_code: report.reason,
        ...(report.status === 'sent' ? {} : { result_at: at }),
      },
    });
    if (count === 0) return null;
    if (report.status === 'delivered') return this.calls.close(tx, row);
    if (report.status !== 'bounced' && report.status !== 'failed') return null;
    const reason = report.reason ?? 'provider_down';
    if (reason === 'provider_refused') {
      this.logger.error(
        `MESSAGE_PROVIDER_REFUSED ${report.channel} ${row.id} ${report.status}`,
      );
    }
    return (await this.isCallNeeded(tx, row))
      ? this.calls.add(tx, row, reason)
      : null;
  }

  /** 不達は数時間後に分かることがある。電話の必要が無くなった予約を、案件にしない */
  private async isCallNeeded(tx: Tx, row: messages): Promise<boolean> {
    if (!mustReach(row.kind)) return false;
    const target = row.reservation_id
      ? await tx.reservations.findUnique({
          where: { id: row.reservation_id },
          select: { status: true, start_at: true },
        })
      : null;
    if (target) {
      if (target.start_at.getTime() <= Date.now()) return false;
      if (!STATUSES[row.kind]?.includes(target.status)) return false;
    }
    if (row.waitlist_id) {
      const waiting = await tx.waitlist.findUnique({
        where: { id: row.waitlist_id },
        select: { status: true },
      });
      if (waiting?.status !== 'notified') return false;
    }
    // 後から送信した通知がある場合は、その結果で判断する
    const later = await tx.messages.count({
      where: {
        store_id: row.store_id,
        reservation_id: row.reservation_id,
        waitlist_id: row.waitlist_id,
        created_at: { gt: row.created_at },
        status: { in: ['queued', 'sent', 'delivered'] },
        kind: row.kind === 'payment_request' ? row.kind : { in: FOLLOW_UPS },
      },
    });
    return later === 0;
  }
}

/** 送信した通知と、店舗・経路・送信サービスの番号がすべて一致する。1 つでも異なれば、別の通知の結果 */
const isSameMessage = (row: messages, report: DeliveryReport): boolean =>
  row.store_id === report.storeId &&
  row.channel === report.channel &&
  (row.provider_id === null ||
    report.providerId === null ||
    row.provider_id === report.providerId);

/** 通知の種類ごとの、内容がまだ有効である予約の状態 */
const CONFIRMED = ['confirmed'];
const CANCELLED = ['cancelled'];
const STATUSES: Record<string, readonly string[] | undefined> = {
  confirmed: CONFIRMED,
  changed: CONFIRMED,
  reminder: CONFIRMED,
  cancelled: CANCELLED,
  request_declined: CANCELLED,
  payment_request: ['hold', 'requested', 'confirmed', 'cancelled', 'no_show'],
};
/** 予約の内容または空席を伝える通知。届いていれば、前の通知の不達を補える */
const FOLLOW_UPS = [
  'confirmed',
  'changed',
  'reminder',
  'cancelled',
  'request_declined',
  'waitlist_open',
];
