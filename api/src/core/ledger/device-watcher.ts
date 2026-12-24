import { Injectable } from '@nestjs/common';
import { toServiceTime } from '@shared/domain/serviceDate';
import { BusinessTransaction, type Tx } from '../business/business-transaction';
import { uuidFrom } from '../business/content-hash';
import { AppLoggerService } from '../logger/logger.service';
import { LedgerRepository } from './ledger.repository';
import { LedgerWriter } from './ledger-writer';
import { isWatchedTime, nextWatchStep } from './store-offline';

/**
 * #2194 «店の端末がすべて切れています» を受信箱に出し、戻ったら下ろす。1 分ごとに呼ばれる。
 *
 * 【設計】ネットの受付を控える判定（store-offline.ts の isGuarded）は、この知らせが閉じるまで続く。
 * 閉じるのは、端末が戻ってから «未送信は 0 件» と知らせてきた後。切れている間に電話で受けた予約を
 * 先に台帳へ入れ、そのあとで取り置いた卓をネットに出すため。
 */
@Injectable()
export class DeviceWatcher {
  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly ledger: LedgerRepository,
    private readonly writer: LedgerWriter,
    private readonly logger: AppLoggerService,
  ) {}

  async runAll(nowMs = Date.now()): Promise<void> {
    const now = new Date(nowMs);
    const stores = await this.transaction.db.$queryRaw<{ id: string }[]>`
      SELECT s.id FROM business.stores s
      WHERE s.status <> 'closed' AND (
        EXISTS (SELECT 1 FROM booking.inbox_items i
          WHERE i.store_id = s.id AND i.status = 'open' AND i.kind = 'web_guard')
        OR (SELECT max(v.last_seen_at) FROM business.devices v WHERE v.store_id = s.id AND v.revoked_at IS NULL)
          BETWEEN ${now}::timestamptz - interval '1 day' AND ${now}::timestamptz - interval '5 minutes')
      ORDER BY s.id`;
    for (const { id } of stores) {
      try {
        await this.run(id, nowMs);
      } catch (error) {
        this.logger.error('DeviceWatchFailed', 'runAll', {
          storeId: id,
          name: (error as Error).name,
        });
      }
    }
  }

  async run(storeId: string, nowMs = Date.now()): Promise<void> {
    const { db } = this.transaction;
    const isWatched = await this.isWatched(db, storeId, nowMs);
    const watch = await this.ledger.readDeviceWatch(db, storeId, nowMs);
    if (nextWatchStep(watch, isWatched, nowMs) === null) return;
    const seq = await this.transaction.run((tx) =>
      this.step(tx, storeId, isWatched, nowMs),
    );
    if (seq !== null) this.writer.announce(storeId, seq);
  }

  /** 店の行をロックしてから読み直す。同時に 2 つ走っても、知らせは 1 件 */
  private async step(
    tx: Tx,
    storeId: string,
    isWatched: boolean,
    nowMs: number,
  ): Promise<number | null> {
    await this.ledger.lockStore(tx, storeId);
    const watch = await this.ledger.readDeviceWatch(tx, storeId, nowMs);
    const step = nextWatchStep(watch, isWatched, nowMs);
    if (step === 'open') return this.open(tx, storeId, watch.lastSeenMs!);
    if (step === null) return null;
    const { id } = watch.notice!;
    return this.writer.changeInboxItem(tx, storeId, id, (item) => ({
      payload: {
        ...item.payload,
        backMs: step === 'note_silent' ? null : (watch.notice!.backMs ?? nowMs),
      },
      ...(step === 'close' ? { status: 'done', handledMs: nowMs } : {}),
    }));
  }

  private async open(
    tx: Tx,
    storeId: string,
    lastSeenMs: number,
  ): Promise<number | null> {
    // 1 回の切断に 1 件。店長が «確認済み» にしたあとに、同じ切断の知らせをもう一度出さない
    const id = uuidFrom(storeId, 'web_guard', lastSeenMs);
    const known = await tx.inbox_items.findUnique({
      where: { id },
      select: { id: true },
    });
    if (known) return null;
    const { settings } = await this.ledger.readHead(tx, storeId);
    return this.writer.addInboxItem(tx, storeId, {
      id,
      kind: 'web_guard',
      payload: {
        // 画面は受付の設定ごとに違う文を出す
        code: `devices_offline_${settings.offlineWebGuard}`,
        sinceMs: lastSeenMs,
        keepTables: settings.offlineMinFreeTables,
        backMs: null,
      },
    });
  }

  private async isWatched(
    tx: Tx,
    storeId: string,
    nowMs: number,
  ): Promise<boolean> {
    const { timeZone, settings } = await this.ledger.readHead(tx, storeId);
    const { serviceDate } = toServiceTime(
      new Date(nowMs),
      timeZone,
      settings.dayEndHour,
    );
    return isWatchedTime(
      await this.ledger.readHours(tx, storeId, serviceDate),
      nowMs,
    );
  }
}
