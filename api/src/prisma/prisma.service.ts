import {
  HttpException,
  Injectable,
  OnModuleInit,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { PrismaClient, Prisma } from '../../../shared/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { withMetrics, withPoolMetrics } from './middlewares/metrics.middleware';
import { env } from 'src/core/config/env';
import { describeErrorForLog } from 'src/core/logger/payload-log-policy';

// グローバルなシングルトンインスタンスを作成
// これにより複数のインスタンス作成を防ぎます
const globalForPrisma = global as unknown as { prisma: PrismaClient };

/** 店向けのスキーマに触る SQL（ORM は "booking"."guests"、生 SQL は booking.guests と書く） */
const BUSINESS_SQL = /\b"?(business|booking|payments|ads|voice)"?\./i;

/**
 * PrismaService
 * ----------------------------------------------------------------------------
 * - PrismaClient を DI し、Nest ライフサイクルに合わせて init / destroy
 * - `$transaction()` ヘルパ & QueryMiddleware で共通ロギング／メトリクス
 * - Graceful shutdown 対応 (`app.enableShutdownHooks()` とセットで使用)
 * - シングルトンパターンでグローバルに1つのインスタンスを再利用
 */
@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);
  private isConnected = false;
  private circuitOpenUntil = 0;
  private consecutiveConnFails = 0;

  // シングルトンパターンで接続を再利用
  readonly prisma: PrismaClient;

  constructor() {
    const enableQueryLogs = env.API_NODE_ENV !== 'production';
    const isWatchMode = process.env.NODE_ENV !== 'production';

    const url = new URL(env.DATABASE_URL);
    // #2194 手元の Postgres は SSL を持たない。明示的に切ったときだけ外す
    const isSslDisabled = url.searchParams.get('sslmode') === 'disable';
    url.searchParams.delete('sslmode');
    const connectionString = url.toString();

    // #904 【設計】Prisma 7 driver adapterの接続上限と待機時間はpg.Pool側で明示管理する
    const pool = withPoolMetrics(
      new Pool({
        connectionString,
        ssl: isSslDisabled ? false : { rejectUnauthorized: false },
        max: env.DB_POOL_MAX,
        connectionTimeoutMillis: env.DB_POOL_CONNECTION_TIMEOUT_MS,
        idleTimeoutMillis: env.DB_POOL_IDLE_TIMEOUT_MS,
        maxLifetimeSeconds: env.DB_POOL_MAX_LIFETIME_SECONDS,
      }),
    );

    // #904 【バグ】idle clientのerror未捕捉によるプロセス終了を防ぎ、Pool状態を構造化ログへ残す
    pool.on('error', (error) => {
      this.logger.error(
        JSON.stringify({
          severity: 'ERROR',
          type: 'pg_pool',
          message: 'Unexpected error on idle PostgreSQL client',
          error: error.message,
          total_count: pool.totalCount,
          idle_count: pool.idleCount,
          waiting_count: pool.waitingCount,
          timestamp: new Date().toISOString(),
        }),
        error.stack,
      );
    });

    this.logger.log(
      JSON.stringify({
        severity: 'INFO',
        type: 'pg_pool_config',
        message: 'PostgreSQL pool configured',
        max: env.DB_POOL_MAX,
        connection_timeout_ms: env.DB_POOL_CONNECTION_TIMEOUT_MS,
        idle_timeout_ms: env.DB_POOL_IDLE_TIMEOUT_MS,
        max_lifetime_seconds: env.DB_POOL_MAX_LIFETIME_SECONDS,
        timestamp: new Date().toISOString(),
      }),
    );

    // #2194 渡したプールは、頼まない限り $disconnect でも閉じない。閉じないと、止めたあとも接続が残る
    const adapter = new PrismaPg(pool, { disposeExternalPool: true });
    const base = new PrismaClient({
      adapter,
      log: enableQueryLogs
        ? ([
            { emit: 'event', level: 'query' } as Prisma.LogDefinition,
            'warn',
            'error',
          ] as any)
        : (['info', 'warn', 'error'] as Prisma.LogLevel[]),
    });

    // Prisma の SQL 実行時間を構造化ログで出力（Cloud Run で見やすく）
    if (enableQueryLogs) {
      // Prisma の型制約上、コンストラクタ引数の log 設定が動的だと
      // $on('query') のシグネチャが `never` になるため any で回避
      (base as any).$on('query', (e: any) => {
        // Cloud Logging の推奨フォーマットに合わせて JSON 一行で出力
        // e.params は JSON 文字列のことがあるため、そのまま出力
        const entry = {
          severity: 'DEBUG',
          type: 'prisma',
          message: 'Prisma query',
          duration_ms: e.duration,
          query: e.query.substring(0, 200),
          // #2194 店向けの表への問い合わせは、引数に客の氏名・電話・PIN のハッシュが載る
          params: BUSINESS_SQL.test(e.query)
            ? '[not logged]'
            : e.params.substring(0, 200),
          target: e.target,
          timestamp: new Date().toISOString(),
        };
        // stdout へ
        console.log(JSON.stringify(entry));
      });
    } else {
      console.log(
        'Prisma $on("query") is not available, skipping query logging',
      );
    }

    if (isWatchMode) {
      // 開発環境ではグローバルインスタンスを再利用
      if (!globalForPrisma.prisma) {
        globalForPrisma.prisma = withMetrics(base);
      }
      this.prisma = globalForPrisma.prisma;
      this.logger.log('Reusing existing Prisma client instance');
    } else {
      this.prisma = withMetrics(base);
    }
  }

  // ----- Nest Lifecycle ---------------------------------------

  async onModuleInit() {
    this.logger.log('PrismaConnecting');
    await this.connectWithRetry();

    // メモリリーク防止のためのシグナルハンドラ
    process.on('SIGINT', async () => {
      await this.onModuleDestroy();
      process.exit(0);
    });
    process.on('SIGTERM', async () => {
      await this.onModuleDestroy();
      process.exit(0);
    });
  }

  async onModuleDestroy() {
    if (this.isConnected) {
      this.logger.log('PrismaDisconnecting');
      try {
        await this.prisma.$disconnect();
        this.isConnected = false;
        this.logger.log('PrismaDisconnected');
      } catch (error) {
        this.logger.error('Error disconnecting Prisma', error);
      }
    }
  }

  private isCircuitOpen() {
    return Date.now() < this.circuitOpenUntil;
  }

  private openCircuit() {
    // 失敗回数に応じて開放時間を指数的に延ばす（ジッター付き）
    const base = Math.min(
      env.PRISMA_OPEN_BASE_MS * 2 ** this.consecutiveConnFails,
      env.PRISMA_OPEN_CAP_MS,
    );
    const jitter = Math.floor(Math.random() * 1000);
    this.circuitOpenUntil = Date.now() + base + jitter;
    this.logger.warn(`DB circuit opened for ~${Math.round(base / 1000)}s`);
  }

  private resetCircuit() {
    this.circuitOpenUntil = 0;
    this.consecutiveConnFails = 0;
  }

  private async connectWithRetry(): Promise<void> {
    this.isConnected = false; // ★ 念のため
    let attempt = 0;
    while (attempt < env.PRISMA_MAX_RETRIES) {
      try {
        await this.prisma.$connect();
        this.isConnected = true;
        this.resetCircuit();
        this.logger.log('PrismaConnected');
        return;
      } catch (err) {
        attempt++;
        this.consecutiveConnFails++;
        const backoff =
          Math.min(1000 * 2 ** attempt, 15_000) +
          Math.floor(Math.random() * 500);
        this.logger.warn(
          `DB connect failed (attempt ${attempt}/${env.PRISMA_MAX_RETRIES}). retry in ${Math.round(backoff / 1000)}s...`,
        );
        await new Promise((r) => setTimeout(r, backoff));
      }
    }
    this.openCircuit();
    if (process.env.NODE_ENV !== 'development')
      throw new Error('Failed to connect DB on startup');
    this.logger.warn('Dev mode: continue without DB connection');
  }

  // ----- Helper Utilities -------------------------------------

  /**
   * データベースが接続されているかを確認する
   * 接続されていない場合は例外をスローする
   */
  ensureConnected() {
    if (!this.isConnected) {
      throw new Error('Database connection is not available');
    }
  }

  /**
   * `withTransaction()` – サービス層で簡単にトランザクションを張るためのユーティリティ
   * 接続管理を強化し、トランザクション完了後に明示的に接続を解放
   */
  async withTransaction<T>(
    exec: (tx: Prisma.TransactionClient) => Promise<T>,
    opts?: {
      maxWait?: number; // TX開始までに接続を掴めるまで待つ時間
      timeout?: number; // TXが開始した後に走ってよい最大時間
      isolationLevel?: Prisma.TransactionIsolationLevel;
      /**
       * #2194 店向けの処理。断った操作（HttpException）を障害として記録せず、
       * 例外の文面から値（客の氏名・電話）を落として記録する。
       */
      isPrivate?: boolean;
    },
  ): Promise<T> {
    if (this.isCircuitOpen()) {
      throw new Error('DB circuit open (temporarily unavailable)');
    }

    this.ensureConnected();
    try {
      const schema = env.DB_SCHEMA;
      const res = await this.prisma.$transaction(
        async (tx) => {
          await tx.$queryRaw`SELECT set_config('search_path', ${schema + ', extensions'}, true)`;
          return exec(tx);
        },
        {
          maxWait: opts?.maxWait ?? env.PRISMA_TX_MAX_WAIT,
          timeout: opts?.timeout ?? env.PRISMA_TX_TIMEOUT,
          isolationLevel: opts?.isolationLevel,
        },
      );
      this.resetCircuit(); // ★ 成功したら回路を閉じる
      return res;
    } catch (error: any) {
      // ★ 到達不能系のみ失敗カウント＆回路を開く
      const msg = String(error?.message || '');
      if (
        msg.includes("Can't reach database server") ||
        msg.includes('ECONN') ||
        msg.includes('ENET') ||
        msg.includes('ETIMEDOUT') ||
        msg.includes('57P01') /* admin_shutdown */ ||
        msg.includes('08006') /* conn failure */
      ) {
        this.consecutiveConnFails++;
        if (this.consecutiveConnFails >= 2) this.openCircuit();
        // 接続が死んだ可能性 → 次回 ensureConnected() で弾けるように
        this.isConnected = false;
      }
      if (!opts?.isPrivate) {
        this.logger.error(`Transaction error: ${error?.message}`, error?.stack);
      } else if (!(error instanceof HttpException)) {
        this.logger.error(
          `Transaction error: ${JSON.stringify(describeErrorForLog(error))}`,
        );
      }
      throw error;
    }
  }

  async safeLogToDb(op: () => Promise<any>, logger = console) {
    try {
      await op();
    } catch (e: any) {
      logger.warn(`[db-log-fallback] ${e?.message}`); // stdout へ
      // 必要ならメモリ/キューに退避し、後で再送
    }
  }
}
