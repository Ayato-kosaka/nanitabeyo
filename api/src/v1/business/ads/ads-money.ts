import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AdsMoneyMode } from '@shared/contracts/ads';
import { type Tx, unavailable } from '../../../core/business';
import { env } from '../../../core/config/env';

/**
 * 広告費の受け取りと、投稿者への振込のスイッチ。
 *
 * 【設計】本番では必ず `off`。実際に受け取り・支払う相手（決済会社・振込の方法）は契約が決まってから
 * AdsMoney の中に実装する。環境変数で切り替えられるようにすると、実装の無いまま «支払い済み» になりうる。
 */
export const adsMoneyMode = (
  settings: Pick<typeof env, 'API_NODE_ENV'> = env,
): AdsMoneyMode => (settings.API_NODE_ENV === 'production' ? 'off' : 'fake');

type Charge = {
  storeId: string;
  campaignId: string;
  amountMinor: number;
  currency: string;
};

/** #2197 投稿の募集のお金が動く、ただ 1 か所。いまは «お試し»（記録だけを残し、実際には動かない） */
@Injectable()
export class AdsMoney {
  readonly mode = adsMoneyMode();

  assertOpen(): void {
    if (this.mode === 'off') {
      throw unavailable('NOT_CONFIGURED', 'ad payments are off');
    }
  }

  /** 店舗から広告費を受け取る。同じ募集で 2 回受け取らない（payments の冪等の鍵） */
  async charge(tx: Tx, charge: Charge): Promise<void> {
    this.assertOpen();
    await tx.payments.createMany({
      data: {
        store_id: charge.storeId,
        purpose: 'ad_campaign',
        ref_id: charge.campaignId,
        provider: 'mock',
        is_live: false,
        status: 'succeeded',
        amount_minor: charge.amountMinor,
        captured_minor: charge.amountMinor,
        currency: charge.currency,
        idempotency_key: `ad:${charge.campaignId}`,
      },
      skipDuplicates: true,
    });
  }

  /** 受け取った広告費を店舗へ返す。返せるのは、受け取った額まで。`key` が同じ返金は 2 回しない */
  async refund(
    tx: Tx,
    refund: Omit<Charge, 'currency'> & {
      key: string;
      requestedBy: string | null;
    },
  ): Promise<void> {
    if (refund.amountMinor === 0) return;
    this.assertOpen();
    const payment = await tx.payments.findFirstOrThrow({
      where: {
        store_id: refund.storeId,
        idempotency_key: `ad:${refund.campaignId}`,
      },
      select: { id: true },
    });
    const { count } = await tx.refunds.createMany({
      data: {
        payment_id: payment.id,
        amount_minor: refund.amountMinor,
        status: 'succeeded',
        reason: 'adjustment',
        requested_by: refund.requestedBy,
        idempotency_key: refund.key,
      },
      skipDuplicates: true,
    });
    if (count === 0) return;
    await tx.payments.update({
      where: { id: payment.id },
      data: {
        refunded_minor: { increment: refund.amountMinor },
        updated_at: new Date(),
      },
      select: { id: true },
    });
  }

  /** 投稿者を振込の相手として登録する。返すのは、振込の相手の側での ID */
  registerCreator(): { accountId: string } | null {
    return this.mode === 'fake' ? { accountId: `demo_${randomUUID()}` } : null;
  }

  /** 投稿者 1 人へ振り込む */
  transfer(itemId: string): { transferId: string } {
    this.assertOpen();
    return { transferId: `demo_${itemId}` };
  }
}
