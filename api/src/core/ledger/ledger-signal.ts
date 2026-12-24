import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { BusinessTransaction } from '../business/business-transaction';

/** 続けて変わったときは、この間隔に 1 回へまとめる（一括の取り込みで、変更の数だけ鳴らさない） */
const GAP_MS = 300;
/** Realtime の無い DB だと分かったら、この間は聞きに行かない */
const RECHECK_MS = 10 * 60_000;

/**
 * #2194 «台帳が変わった» の合図。受け取った端末は GET /changes を呼ぶ。
 *
 * 【設計】合図には番号しか載せない（中身を載せると、権限の判定と個人情報の扱いが 2 か所になる）。
 * 送るのは DB の関数 booking.signal_ledger（20261224T0500）で、店ごとの非公開チャンネルへ流す。
 * 届かなくても端末は一定の間隔で取りに来るので、ここの失敗は操作の失敗にしない・やり直さない。
 */
@Injectable()
export class LedgerSignal implements OnModuleDestroy {
  /** 送ったばかりの店と、その後に進んだ番号 */
  private readonly recent = new Map<
    string,
    { timer: NodeJS.Timeout; seq: number | null }
  >();
  private isMissingUntilMs = 0;

  constructor(private readonly transaction: BusinessTransaction) {}

  onModuleDestroy(): void {
    for (const { timer } of this.recent.values()) clearTimeout(timer);
    this.recent.clear();
  }

  async changed(storeId: string, seq: number): Promise<void> {
    if (Date.now() < this.isMissingUntilMs) return;
    const last = this.recent.get(storeId);
    if (last) {
      last.seq = Math.max(last.seq ?? 0, seq);
      return;
    }
    const timer = setTimeout(() => {
      const later = this.recent.get(storeId)?.seq ?? null;
      this.recent.delete(storeId);
      if (later !== null) {
        void this.changed(storeId, later).catch(() => undefined);
      }
    }, GAP_MS);
    timer.unref();
    this.recent.set(storeId, { timer, seq: null });
    const [{ sent }] = await this.transaction.db.$queryRaw<{ sent: boolean }[]>`
      SELECT booking.signal_ledger(${storeId}::uuid, ${seq}::bigint) AS sent`;
    if (!sent) this.isMissingUntilMs = Date.now() + RECHECK_MS;
  }
}
