import { Injectable } from '@nestjs/common';
import type { MessageError } from '@shared/contracts/messaging';
import { isNoticeOver } from '@shared/domain/ledger/settled';
import type { MessageKind } from '@shared/domain/messaging';
import type { ReservationStatus } from '@shared/domain/reservationStatus';
import type { messages } from '../../../../../shared/prisma/client';
import type { Tx } from '../../../core/business';
import { LedgerWriter } from '../../../core/ledger';
import { isToldInApp } from '../../guest-notices/notice-outbox';

/**
 * 未達のときに、店舗が電話で連絡する通知。予約の内容と、お客様の手続きに必要な URL を伝えるもの。
 * 店頭の順番待ちの呼び出しは店舗が目の前で行い、来店後のお礼は電話で伝える内容ではないため、含めない
 */
const MUST_REACH: readonly string[] = [
  'confirmed',
  'reminder',
  'cancelled',
  'request_declined',
  'changed',
  'waitlist_open',
  'payment_request',
] satisfies MessageKind[];
export const mustReach = (kind: string): boolean => MUST_REACH.includes(kind);

/** #2194 受付管理の「電話での連絡が必要」な案件。返す番号は、確定した後に `announce` へ渡す */
@Injectable()
export class GuestCallRequests {
  constructor(private readonly writer: LedgerWriter) {}

  /**
   * 1 通につき 1 件。担当者が対応を完了した後に同じ通知の結果が届いても、再び登録しない。
   * 来店の前の連絡は、来店したか取り消された後なら登録しない。
   * アプリ内通知で知らせているお客様は、メールアドレスの登録が無いだけなら登録しない（MUST_REACH は、すべてアプリ内通知
   * でも届ける種類）。メールが未達の場合は、宛先を修正できるように登録し、電話での連絡は案内しない（check_contact）
   */
  async add(
    tx: Tx,
    row: messages,
    reason: MessageError,
  ): Promise<number | null> {
    if ((await this.find(tx, row)).length > 0) return null;
    if (await this.isOver(tx, row)) return null;
    const isTold = await isToldInApp(tx, row);
    if (isTold && reason === 'no_contact') return null;
    return this.writer.addInboxItem(tx, row.store_id, {
      kind: 'delivery_failed',
      reservationId: row.reservation_id,
      payload: {
        code: isTold ? 'check_contact' : 'call_guest',
        messageId: row.id,
        messageKind: row.kind,
        reason,
        ...(row.waitlist_id ? { waitlistIds: [row.waitlist_id] } : {}),
      },
    });
  }

  private async isOver(tx: Tx, row: messages): Promise<boolean> {
    if (!row.reservation_id) return false;
    const booked = await tx.reservations.findUnique({
      where: { id: row.reservation_id },
      select: { status: true, arrived_at: true },
    });
    return (
      booked !== null &&
      isNoticeOver(row.kind, {
        status: booked.status as ReservationStatus,
        arrivedMs: booked.arrived_at?.getTime() ?? null,
      })
    );
  }

  /** 未達として登録した後に、到達が確認できた */
  async close(tx: Tx, row: messages): Promise<number | null> {
    let seq: number | null = null;
    for (const { id, status } of await this.find(tx, row)) {
      if (status !== 'open') continue;
      seq = await this.writer.changeInboxItem(tx, row.store_id, id, () => ({
        status: 'done',
        handledMs: Date.now(),
      }));
    }
    return seq;
  }

  private find(tx: Tx, row: messages) {
    return tx.inbox_items.findMany({
      where: {
        store_id: row.store_id,
        kind: 'delivery_failed',
        payload: { path: ['messageId'], equals: row.id },
      },
      select: { id: true, status: true },
    });
  }

  announce(storeId: string, seq: number | null): void {
    if (seq !== null) this.writer.announce(storeId, seq);
  }
}
