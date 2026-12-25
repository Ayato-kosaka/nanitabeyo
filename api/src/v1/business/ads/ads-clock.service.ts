import { Injectable } from '@nestjs/common';
import { MIN_CAMPAIGN_DAYS } from '@shared/domain/ads/campaign';
import { BusinessTransaction, type Tx } from '../../../core/business';
import { PayoutsService } from './payouts.service';

export type AdsTick = {
  started: number;
  ended: number;
  expired: number;
  settling: number;
  hasPayouts: boolean;
  /** 振込を実行した一覧の数 */
  transferred: number;
};

/** #2197 時刻で進む状態をまとめて進める。間が空いても、次の 1 回で追いつく */
@Injectable()
export class AdsClock {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly payouts: PayoutsService,
  ) {}

  async tick(now = new Date()): Promise<AdsTick> {
    const moved = await this.transaction.run((tx) => this.move(tx, now));
    const hasPayouts = await this.payouts.draft(now);
    return {
      ...moved,
      hasPayouts,
      transferred: await this.payouts.transferDue(now),
    };
  }

  private async move(tx: Tx, now: Date) {
    const started = await tx.$executeRaw`
      UPDATE ads.campaigns cam SET status = 'active', updated_at = ${now}, lock_no = lock_no + 1
      WHERE cam.status = 'scheduled' AND cam.starts_at <= ${now}`;
    const ended = await tx.$executeRaw`
      UPDATE ads.campaigns cam SET status = 'ended', updated_at = ${now}, lock_no = lock_no + 1
      WHERE cam.status IN ('active', 'paused') AND cam.ends_at <= ${now}`;
    // 支払いが無いまま、残りの期間が足りなくなった募集を閉じる
    const expired = await tx.$executeRaw`
      UPDATE ads.campaigns cam SET status = 'canceled', updated_at = ${now}, lock_no = lock_no + 1
      WHERE cam.status = 'awaiting_payment' AND cam.ends_at < ${now}::timestamptz + make_interval(days => ${MIN_CAMPAIGN_DAYS}::int)`;
    // 来店と取り消しを待つ日数が過ぎてから、運営の確認へ回す
    const settling = await tx.$executeRaw`
      UPDATE ads.campaigns cam SET status = 'settling', updated_at = ${now}, lock_no = lock_no + 1
      FROM ads.rule_versions rul
      WHERE rul.id = cam.rule_version_id AND cam.status = 'ended'
        AND cam.ends_at + make_interval(days => GREATEST(rul.attribution_days, rul.hold_days)) <= ${now}`;
    return { started, ended, expired, settling };
  }
}
