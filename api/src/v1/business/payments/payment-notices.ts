import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { MergeCode } from '@shared/domain/ledger/merge';
import { env } from '../../../core/config/env';
import {
  BusinessTransaction,
  type Tx,
  unavailable,
} from '../../../core/business';
import { payLinkToken } from '../../../core/business/secrets';
import {
  enqueueOutbox,
  LedgerRepository,
  LedgerWriter,
  OutboxDispatcher,
  OutboxRegistry,
} from '../../../core/ledger';
import type { PaymentRecord, ReservationMoney } from './payments.store';

/** 受信箱の «お金» の項目（kind = payment）の種類。画面はこの code で文を選ぶ */
export const PAYMENT_INBOX_CODES = [
  /** キャンセル料を請求するか、まだ決めていない */
  'fee_decision',
  /** 客に支払いのリンクを送る（カードへの請求が通らなかった） */
  'pay_link_needed',
  /** 戻した予約の客に、カードの登録し直しを頼む */
  'card_again_needed',
  /** リンクの期限までに払われなかった */
  'fee_failed',
  'refund_failed',
  /** #2393・#2405 キャンセル料を受け取った予約が、店舗都合のキャンセルか確定に変わり、返金するか、まだ決めていない */
  'refund_decision',
  /** 不審請求の申し立て。期限までに店が答える */
  'disputed',
  /** #2399 口座の接続が切れ、請求・返金の結果を確かめられない */
  'payment_account_disconnected',
] as const;
export type PaymentInboxCode = (typeof PAYMENT_INBOX_CODES)[number];

type Target = Pick<ReservationMoney, 'storeId' | 'reservationId'>;
/** トランザクションが確定した後に呼ぶ。端末へ知らせ、積んだものを送り始める */
export type Announce = () => void;
const NOTHING: Announce = () => undefined;
/** 下ろそうとした知らせが、その間にまた要るようになった */
class StillNeeded extends Error {}

/**
 * #2197 お金のことを客と店に知らせる。送るのはメッセージの担当で、ここは «送るもの» を積むだけ。
 *
 * 【設計】知らせの元になった状態の更新と、同じトランザクションで積む。分けると、間で止まったときに、
 * 状態だけが進み、知らせを積み直すきっかけが残らない（#2363）。
 */
@Injectable()
export class PaymentNotices {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
    private readonly writer: LedgerWriter,
    private readonly registry: OutboxRegistry,
    private readonly dispatcher: OutboxDispatcher,
  ) {}

  askToPay(tx: Tx, target: Target, paymentId: string): Promise<Announce> {
    return this.tell(
      tx,
      'message.payment_request',
      target,
      paymentId,
      'pay_link_needed',
    );
  }
  askForCard(tx: Tx, target: Target, paymentId: string): Promise<Announce> {
    return this.tell(
      tx,
      'message.payment_request',
      target,
      paymentId,
      'card_again_needed',
    );
  }
  feeCharged(tx: Tx, fee: PaymentRecord): Promise<Announce> {
    return this.tell(tx, 'message.fee_charged', fee, fee.id, null);
  }

  /** 同じこと（`about` が同じ）を、1 回だけ尋ねる。店が片付けた後は、もう尋ねない（#2393・#2399） */
  async askStoreOnce(
    tx: Tx,
    target: Target,
    code: PaymentInboxCode,
    about:
      | { paymentId: string; isCancelled?: boolean }
      | { operationId: string },
  ): Promise<Announce> {
    await this.ledger.lockStore(tx, target.storeId);
    const asked = await tx.inbox_items.count({
      where: {
        store_id: target.storeId,
        reservation_id: target.reservationId,
        kind: 'payment',
        AND: [
          { payload: { path: ['code'], equals: code } },
          ...Object.entries(about).map(([key, value]) => ({
            payload: { path: [key], equals: value },
          })),
        ],
      },
    });
    return asked > 0 ? NOTHING : this.askStore(tx, target, code, { ...about });
  }

  /**
   * この予約の «お金のこと» として、`code` を尋ねたことがあるか。店が片付けたものを含む
   * @param sinceMs 渡すと、まだ片付いていないものと、この時刻より後に片付けたものだけを数える
   */
  async hasAsked(
    tx: Tx,
    { storeId, reservationId }: Target,
    code: MergeCode,
    sinceMs: number | null = null,
  ): Promise<boolean> {
    const count = await tx.inbox_items.count({
      where: {
        store_id: storeId,
        reservation_id: reservationId,
        kind: 'payment',
        payload: { path: ['code'], equals: code },
        ...(sinceMs === null
          ? {}
          : {
              OR: [
                { status: 'open' },
                { handled_at: { gte: new Date(sinceMs) } },
              ],
            }),
      },
    });
    return count > 0;
  }

  /** 受信箱に «人が決めること» を置く。同じことが残っていれば足さない */
  async askStore(
    tx: Tx,
    { storeId, reservationId }: Target,
    code: PaymentInboxCode,
    details: Record<string, string | number | boolean | null> = {},
  ): Promise<Announce> {
    // 調べる前に握る。同時に来たもう 1 つと、同じ知らせを 2 つ置かない
    await this.ledger.lockStore(tx, storeId);
    const same = await tx.inbox_items.findFirst({
      where: {
        store_id: storeId,
        reservation_id: reservationId,
        kind: 'payment',
        status: 'open',
        payload: { path: ['code'], equals: code },
      },
      select: { id: true },
    });
    if (same) return NOTHING;
    const seq = await this.writer.addInboxItem(tx, storeId, {
      kind: 'payment',
      reservationId,
      payload: { code, ...details },
    });
    return () => this.writer.announce(storeId, seq);
  }

  /** 状態の更新と同じトランザクションで下ろす。更新の後に止まっても、下ろすきっかけを失わない */
  async lower(
    tx: Tx,
    { storeId, reservationId }: Target,
    code: PaymentInboxCode,
  ): Promise<Announce> {
    await this.ledger.lockStore(tx, storeId);
    const items = await tx.inbox_items.findMany({
      where: {
        store_id: storeId,
        reservation_id: reservationId,
        kind: 'payment',
        status: 'open',
        payload: { path: ['code'], equals: code },
      },
      select: { id: true },
    });
    let seq: number | null = null;
    for (const { id } of items) {
      seq = await this.writer.changeInboxItem(tx, storeId, id, () => ({
        status: 'done',
        handledMs: Date.now(),
      }));
    }
    return () => {
      if (seq !== null) this.writer.announce(storeId, seq);
    };
  }

  /**
   * 決まったことの項目を、受信箱から下ろす。店の人が片付けた記録とは分ける（した人 = 決済）。
   * `settledCodes` は店の行を握った後にもう一度呼ぶ。読んだ後に置かれた知らせは下ろさない
   */
  async clear(
    target: Target & Pick<ReservationMoney, 'serviceDate'>,
    settledCodes: (tx: Tx) => Promise<readonly PaymentInboxCode[]>,
  ): Promise<void> {
    const { db } = this.transaction;
    const codes = await settledCodes(db);
    const items = await db.inbox_items.findMany({
      where: {
        store_id: target.storeId,
        reservation_id: target.reservationId,
        kind: 'payment',
        status: 'open',
        OR: codes.map((code) => ({
          payload: { path: ['code'], equals: code },
        })),
      },
      select: { id: true, payload: true },
    });
    for (const { id, payload } of items) {
      const { code } = payload as { code: PaymentInboxCode };
      try {
        await this.writer.write({
          storeId: target.storeId,
          serviceDate: target.serviceDate,
          mutationId: randomUUID(),
          command: { type: 'inbox.resolve', id },
          channel: 'staff',
          actor: { kind: 'system', job: 'payment' },
          alongside: async (tx) => {
            if (!(await settledCodes(tx)).includes(code))
              throw new StillNeeded();
          },
        });
      } catch (error) {
        if (!(error instanceof StillNeeded)) throw error;
      }
    }
  }

  /** 送る係がまだ無い環境では、店に «リンクを送ってください» と頼む */
  private async tell(
    tx: Tx,
    topic: string,
    target: Target,
    paymentId: string,
    fallback: PaymentInboxCode | null,
  ): Promise<Announce> {
    if (!this.registry.findHandler(topic)) {
      return fallback ? this.askStore(tx, target, fallback) : NOTHING;
    }
    await enqueueOutbox(tx, target.storeId, [
      {
        topic,
        payload: { reservationId: target.reservationId, paymentId },
        coalesceKey: `${topic}:${paymentId}`,
      },
    ]);
    return () => this.dispatcher.kick();
  }
}

/** 客の支払いの画面の URL。支払いの行の ID から、いつでも同じものを作れる */
export function payUrl(paymentId: string): string {
  if (!env.BUSINESS_WEB_BASE_URL) {
    throw unavailable('NOT_CONFIGURED', 'BUSINESS_WEB_BASE_URL is missing');
  }
  return new URL(
    `/pay/${payLinkToken(paymentId)}`,
    env.BUSINESS_WEB_BASE_URL,
  ).toString();
}
