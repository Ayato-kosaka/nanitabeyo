import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import type {
  LedgerEvent,
  LedgerState,
  PatchOp,
} from '@shared/domain/ledger/types';
import { Prisma } from '../../../../shared/prisma/client';
import type { ActorContext } from '../business/actor';
import { BusinessContextService } from '../business/business-context';
import { BusinessTransaction, type Tx } from '../business/business-transaction';
import { readDbError } from '../business/db-error';
import { CloudTasksService } from '../cloud-tasks/cloud-tasks.service';
import { env } from '../config/env';
import { AppLoggerService } from '../logger/logger.service';

export type OutboxEntry = {
  topic: string;
  payload: Prisma.InputJsonObject;
  connectionId?: string | null;
  /** 同じ対象の、まだ送っていない古い送信を置き換える（在庫は最新だけ送ればよい） */
  coalesceKey?: string | null;
  notBefore?: Date;
};
/** 台帳の 1 回の変更。何を外へ送るかを決める材料 */
export type LedgerWritten = {
  storeId: string;
  mutationId: string;
  command: LedgerCommand;
  actor: ActorContext;
  before: LedgerState;
  after: LedgerState;
  patch: readonly PatchOp[];
  events: readonly LedgerEvent[];
};
/** 台帳の変更から送るものを作る。台帳と同じトランザクションの中で呼ばれる。ここで外部を呼ばない */
export type OutboxPlanner = (
  written: LedgerWritten,
  tx: Tx,
) => OutboxEntry[] | Promise<OutboxEntry[]>;

export type OutboxMessage = {
  id: string;
  storeId: string;
  connectionId: string | null;
  topic: string;
  payload: Prisma.JsonObject;
  /** 何回目の送信か（1 から）。同じ物が 2 回届きうるので、送り先には id を冪等の鍵として渡す */
  attempt: number;
};
export type OutboxHandler = (message: OutboxMessage) => Promise<void>;

/** 直しても通らない失敗（宛先が無い・内容が拒まれた）。やり直さずに止める */
export class OutboxPermanentError extends Error {
  constructor(
    code: string,
    readonly statusCode?: number,
  ) {
    super(code);
  }
}

/** やり直せば通るかもしれない失敗。相手と約束した間隔で送り直すとき・相手の返事の番号を残すときに投げる */
export class OutboxRetryError extends Error {
  constructor(
    code: string,
    readonly retryAfterSeconds: number,
    readonly statusCode?: number,
  ) {
    super(code);
  }
}

/**
 * #2194 外へ送るものの登録所。連携・メッセージのモジュールが onModuleInit で足す。
 *
 *   outbox.plan((written) => [{ topic: 'message.confirm', payload: { reservationId } }]);
 *   outbox.handle('message.confirm', async ({ payload }) => { ... });
 *
 * 店舗とお客様への連絡ではなく、応答の遅い相手から読むだけの処理は、`isSlow` を付けて別の列で行う
 */
@Injectable()
export class OutboxRegistry {
  private readonly planners: OutboxPlanner[] = [];
  private readonly handlers = new Map<string, OutboxHandler>();
  private readonly slow = new Set<string>();

  plan(planner: OutboxPlanner): void {
    this.planners.push(planner);
  }

  handle(
    topic: string,
    handler: OutboxHandler,
    { isSlow = false }: { isSlow?: boolean } = {},
  ): void {
    if (this.handlers.has(topic)) {
      throw new Error(`OUTBOX_HANDLER_DUPLICATED:${topic}`);
    }
    this.handlers.set(topic, handler);
    if (isSlow) this.slow.add(topic);
  }

  slowTopics(): string[] {
    return [...this.slow];
  }

  findHandler(topic: string): OutboxHandler | undefined {
    return this.handlers.get(topic);
  }

  async planAll(written: LedgerWritten, tx: Tx): Promise<OutboxEntry[]> {
    const entries: OutboxEntry[] = [];
    for (const planner of this.planners) {
      entries.push(...(await planner(written, tx)));
    }
    return entries;
  }
}

/** 送信をトランザクションの中で積む。台帳を通らない処理（決済・招待）もこれで積む */
export async function enqueueOutbox(
  tx: Tx,
  storeId: string,
  entries: readonly OutboxEntry[],
): Promise<void> {
  for (const entry of entries) {
    const at = entry.notBefore ?? new Date();
    await tx.$executeRaw`
      INSERT INTO booking.outbox (store_id, connection_id, topic, coalesce_key, payload, next_attempt_at)
      VALUES (${storeId}::uuid, ${entry.connectionId ?? null}::uuid, ${entry.topic}, ${entry.coalesceKey ?? null},
        ${JSON.stringify(entry.payload)}::jsonb, ${at})
      ON CONFLICT (store_id, topic, coalesce_key) WHERE status = 'pending' AND coalesce_key IS NOT NULL
      DO UPDATE SET payload = EXCLUDED.payload, connection_id = EXCLUDED.connection_id,
        next_attempt_at = LEAST(outbox.next_attempt_at, EXCLUDED.next_attempt_at)`;
  }
}

/** 送っている途中で台が落ちたとき、この時間のあと別の台が拾い直す */
const LEASE = Prisma.sql`interval '2 minutes'`;
const HANDLER_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 10;

/** 1 件ずつ順に送る列。`batch` は、1 回に取り出す件数 */
type Lane = {
  isSlow: boolean;
  batch: number;
  running: Promise<number> | null;
  isRequestedAgain: boolean;
};
const newLane = (isSlow: boolean, batch: number): Lane => ({
  isSlow,
  batch,
  running: null,
  isRequestedAgain: false,
});

/**
 * #2194 積まれたものを外へ送る係。何台で同時に動いても、1 件を同時に 2 度は送らない。
 *
 * 【設計】«送った» を記録する前に落ちれば、もう一度送る（少なくとも 1 回）。ちょうど 1 回にはできないので、
 * 送り先が見分けられるように id を渡す。失敗は 30 秒から倍々に空けて 10 回まで。
 *
 * 遅い処理（`isSlow`）は別の列で行い、予約の確認などを待たせない。取り出すのは 1 件ずつとする。まとめて取り出すと、
 * 後ろの処理が、始まる前に上の LEASE を過ぎ、別の台でも行われるため。
 */
@Injectable()
export class OutboxDispatcher implements OnModuleDestroy {
  private readonly lanes = [newLane(false, 20), newLane(true, 1)];
  private readonly timers = new Set<NodeJS.Timeout>();
  private isClosing = false;

  constructor(
    private readonly transaction: BusinessTransaction,
    private readonly registry: OutboxRegistry,
    private readonly context: BusinessContextService,
    private readonly cloudTasks: CloudTasksService,
    private readonly logger: AppLoggerService,
  ) {}

  /** 積んだトランザクションが確定した直後に呼ぶ。待たせない。失敗しても定期の処理が拾う */
  kick(): void {
    if (env.BOOKING_OUTBOX_DISPATCH === 'off' || this.isClosing) return;
    const work =
      env.BOOKING_OUTBOX_DISPATCH === 'inline'
        ? this.drain()
        : this.cloudTasks.enqueueOutboxDrain();
    void work.catch((error: Error) =>
      this.logger.error('OutboxKickFailed', 'OutboxDispatcher', {
        name: error.name,
      }),
    );
  }

  /** `delayMs` の後に kick する。定期の見回りが無い環境で、時刻を指定して積んだものを送る */
  kickAfter(delayMs: number): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      this.kick();
    }, delayMs);
    timer.unref();
    this.timers.add(timer);
  }

  /** 送る時刻が来ているものを、無くなるまで送る。送った件数を返す */
  async drain(): Promise<number> {
    const counts = await Promise.all(
      this.lanes.map((lane) => this.drainLane(lane)),
    );
    return counts.reduce((sum, count) => sum + count, 0);
  }

  private drainLane(lane: Lane): Promise<number> {
    if (lane.running) {
      lane.isRequestedAgain = true;
      return lane.running;
    }
    lane.running = this.drainAll(lane).finally(() => {
      lane.running = null;
    });
    return lane.running;
  }

  /** 送りかけのものを終えてから止める。止めたあとに残りを送るのは、次に動いた台 */
  async onModuleDestroy(): Promise<void> {
    this.isClosing = true;
    for (const timer of this.timers) clearTimeout(timer);
    await Promise.allSettled(this.lanes.map(async (lane) => lane.running));
  }

  private async drainAll(lane: Lane): Promise<number> {
    let sent = 0;
    for (;;) {
      lane.isRequestedAgain = false;
      const messages = await this.claim(lane);
      for (const message of messages) {
        if (await this.deliver(message)) sent += 1;
      }
      if (messages.length < lane.batch && !lane.isRequestedAgain) return sent;
    }
  }

  private async claim({ isSlow, batch }: Lane): Promise<OutboxMessage[]> {
    const slowTopics = this.registry.slowTopics();
    if (isSlow && slowTopics.length === 0) return [];
    const rows = await this.transaction.db.$queryRaw<
      {
        id: bigint;
        store_id: string;
        connection_id: string | null;
        topic: string;
        payload: Prisma.JsonObject;
        attempts: number;
      }[]
    >`
      UPDATE booking.outbox o SET status = 'sending', attempts = o.attempts + 1,
        next_attempt_at = now() + ${LEASE}
      WHERE o.id IN (
        SELECT id FROM booking.outbox
        WHERE status IN ('pending', 'sending') AND next_attempt_at <= now()
          AND (topic = ANY(${slowTopics})) = ${isSlow}
        ORDER BY id LIMIT ${batch} FOR UPDATE SKIP LOCKED)
      RETURNING o.id, o.store_id, o.connection_id, o.topic, o.payload, o.attempts`;
    return rows
      .sort((a, b) => Number(a.id - b.id))
      .map((row) => ({
        id: String(row.id),
        storeId: row.store_id,
        connectionId: row.connection_id,
        topic: row.topic,
        payload: row.payload,
        attempt: row.attempts,
      }));
  }

  private async deliver(message: OutboxMessage): Promise<boolean> {
    try {
      const handler = this.registry.findHandler(message.topic);
      if (!handler) throw new OutboxPermanentError('NO_HANDLER');
      await this.context.runAs({ kind: 'system', job: 'outbox' }, () =>
        withTimeout(handler(message)),
      );
      await this.transaction.db.outbox.update({
        where: { id: BigInt(message.id) },
        data: { status: 'sent', sent_at: new Date(), last_error: null },
        select: { id: true },
      });
      return true;
    } catch (error) {
      await this.noteFailure(message, error as Error);
      return false;
    }
  }

  private async noteFailure(message: OutboxMessage, error: Error) {
    const isFinal =
      error instanceof OutboxPermanentError || message.attempt >= MAX_ATTEMPTS;
    // 相手の返事には客の情報が入りうる。残すのは例外の種類と、こちらで付けた code だけ
    const code =
      error instanceof OutboxPermanentError || error instanceof OutboxRetryError
        ? error.message
        : error.name;
    this.logger.warn('OutboxDeliveryFailed', 'OutboxDispatcher', {
      id: message.id,
      topic: message.topic,
      attempt: message.attempt,
      isFinal,
      code,
    });
    const delaySeconds =
      error instanceof OutboxRetryError
        ? error.retryAfterSeconds
        : 30 * 2 ** (message.attempt - 1);
    // 待っている間に新しい送信が積まれていれば、古いほうは要らない（戻すと一意の制約にも当たる）
    const requeue = () => this.transaction.db.$executeRaw`
      UPDATE booking.outbox o SET
        status = CASE WHEN ${isFinal} THEN 'failed'
          WHEN EXISTS (SELECT 1 FROM booking.outbox n WHERE n.store_id = o.store_id AND n.topic = o.topic
            AND n.coalesce_key = o.coalesce_key AND n.status = 'pending') THEN 'superseded'
          ELSE 'pending' END,
        last_error = ${code}, next_attempt_at = now() + make_interval(secs => ${delaySeconds}),
        last_status_code = ${(error as OutboxPermanentError).statusCode ?? null}::int
      WHERE o.id = ${BigInt(message.id)}`;
    try {
      await requeue();
    } catch (conflicted) {
      if (readDbError(conflicted)?.sqlState !== '23505') throw conflicted;
      // 確かめた直後に新しい送信が確定した。もう見えるので、2 回目は superseded になる。
      // ここで投げると、一緒に取り出した残りの送信も 2 分止まる
      await requeue();
    }
  }
}

async function withTimeout(work: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error('OUTBOX_TIMEOUT')),
      HANDLER_TIMEOUT_MS,
    );
  });
  try {
    await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
