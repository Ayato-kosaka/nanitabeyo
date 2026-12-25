import { Injectable, Logger } from '@nestjs/common';
import { BusinessTransaction } from '../../../core/business';
import { LedgerWriter, PracticeStore } from '../../../core/ledger';

/** 9 日分をまとめて書くため、通常の操作より時間がかかる */
const TIMEOUT_MS = 30_000;

/** #2194 練習用の店舗を、いつ開いても «営業中の姿» に保つ */
@Injectable()
export class PracticeService {
  private readonly logger = new Logger(PracticeService.name);

  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly practice: PracticeStore,
    private readonly writer: LedgerWriter,
  ) {}

  /** すべての練習用の店舗の予約を入れ直す。1 店舗の失敗で、残りを止めない */
  async refreshAll(nowMs = Date.now()): Promise<number> {
    const stores = await this.transaction.db.stores.findMany({
      where: { is_demo: true, status: 'active' },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    let refreshed = 0;
    for (const { id } of stores) {
      try {
        const days = await this.practice.prepare(
          this.transaction.db,
          id,
          nowMs,
        );
        const seq = await this.transaction.run(
          (tx) => this.practice.replace(tx, id, days),
          { timeoutMs: TIMEOUT_MS },
        );
        this.writer.announce(id, seq);
        refreshed++;
      } catch (error) {
        this.logger.error(
          `PRACTICE_REFRESH_FAILED ${id} ${error instanceof Error ? error.name : 'unknown'}`,
        );
      }
    }
    return refreshed;
  }
}
