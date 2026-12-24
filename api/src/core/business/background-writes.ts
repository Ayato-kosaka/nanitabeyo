import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { AppLoggerService } from '../logger/logger.service';

/**
 * #2194 応答を待たせずに行う書き込み（使った時刻の控え・断った操作の履歴）。
 *
 * 【設計】失敗しても本来の操作の結果は変えず、記録だけ残す。停止するときは書き終えるのを待つ。
 * 途中で DB の接続を閉じると、書き込みが失われるうえ、接続プールの終了処理が完了しない。
 */
@Injectable()
export class BackgroundWrites implements OnModuleDestroy {
  private readonly running = new Set<Promise<void>>();

  constructor(private readonly logger: AppLoggerService) {}

  /** `failureEvent` は、失敗したときのログの名前 */
  start(failureEvent: string, write: Promise<unknown>): void {
    const settled: Promise<void> = write
      .then(
        () => undefined,
        (error: Error) =>
          this.logger.warn(failureEvent, 'BackgroundWrites', {
            name: error.name,
          }),
      )
      .finally(() => this.running.delete(settled));
    this.running.add(settled);
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all(this.running);
  }
}
