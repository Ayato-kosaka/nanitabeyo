// api/src/core/static-master/static-master.service.ts
//

import { Inject, Injectable } from '@nestjs/common';
import { Bucket, Storage } from '@google-cloud/storage';
import { TableRow } from '../../../../shared/utils/devDB.types';
import { remoteConfigSchema } from '../../../../shared/remoteConfig/remoteConfig.schema';
import { PrismaService } from '../../prisma/prisma.service';
import { env } from '../config/env';
import { AppLoggerService } from '../logger/logger.service';
import { STATIC_MASTER_CLIENT } from './static-master.constants';
import {
  STATIC_MASTER_READERS,
  StaticMasterTable,
} from './static-master.database';

type Rows = TableRow<StaticMasterTable>[];

/** 読めたが、そのまま使うと API が止まる値。人が直すまで続くので error で残す */
class UnusableMasterError extends Error {}

/**
 * #2194 【設計】権限の 3 表は、DB が答えなくても公開の JSON へ戻らない。
 * JSON は書き出しをやめた時点の中身で止まっているので、戻ると、外したはずの管理権限が復活する。
 */
const DATABASE_ONLY: ReadonlySet<StaticMasterTable> = new Set([
  'permissions',
  'role_permissions',
  'user_roles',
]);

/**
 * 読み取り専用マスタ（設定値・権限・プロンプト）。
 *
 * #2194 【設計】正は DB の表（`STATIC_MASTER_SOURCE=database`）。`gcs` なら、これまでどおり公開の JSON を読む。
 *
 * | 状態                          | 返すもの                                   |
 * | ----------------------------- | ------------------------------------------ |
 * | 5 分以内に読んだ              | 手元の値                                   |
 * | 読み直せた                    | 新しい値                                   |
 * | 読み直せない / 値が壊れている | 最後に読めた値（30 秒後にまた読みに行く）  |
 * | 起動してから 1 度も読めない   | 公開の JSON（権限の 3 表は戻らずに失敗）   |
 */
@Injectable()
export class StaticMasterService {
  /** GCS バケットハンドル（ctor で安全に初期化） */
  private readonly bucket: Bucket;

  constructor(
    @Inject(STATIC_MASTER_CLIENT) private readonly storage: Storage,
    private readonly prisma: PrismaService,
    private readonly logger: AppLoggerService,
  ) {
    this.bucket = this.storage.bucket(env.GCS_BUCKET_PUBLIC_NAME);
  }

  /** ───────── キャッシュ領域 ───────── */
  private readonly cache = new Map<
    StaticMasterTable,
    { rows: Rows; expiresAt: number }
  >();
  /** 期限が切れた瞬間に来た要求が、同じ表を一斉に読みに行かないようにまとめる */
  private readonly loading = new Map<StaticMasterTable, Promise<Rows>>();

  private readonly CACHE_TTL_MS = 5 * 60 * 1_000; // 5 min
  private readonly RETRY_AFTER_MS = 30 * 1_000;
  /**
   * #2194 【性能】設定値は全部の要求が最初に読む。DB の接続待ちは最長 60 秒あるので、
   * そのまま待つと、DB が混んだだけで設定値を読むところに全部の要求が並ぶ。
   */
  private readonly DB_TIMEOUT_MS = 3 * 1_000;

  /**
   * 🗂️ 静的マスタデータを取得するユーティリティ関数。
   *
   * @param tableName - 対象となるマスタテーブル名
   * @returns 該当マスタのレコード配列
   */
  async getStaticMaster<T extends StaticMasterTable>(
    tableName: T,
  ): Promise<TableRow<T>[]> {
    const cached = this.cache.get(tableName);
    if (cached && Date.now() < cached.expiresAt)
      return cached.rows as TableRow<T>[];

    let loading = this.loading.get(tableName);
    if (!loading) {
      loading = this.refresh(tableName).finally(() =>
        this.loading.delete(tableName),
      );
      this.loading.set(tableName, loading);
    }
    return (await loading) as TableRow<T>[];
  }

  private async refresh(tableName: StaticMasterTable): Promise<Rows> {
    const last = this.cache.get(tableName);
    const keep = (rows: Rows, ttl: number) => {
      this.cache.set(tableName, { rows, expiresAt: Date.now() + ttl });
      return rows;
    };
    const isDatabase = env.STATIC_MASTER_SOURCE === 'database';

    try {
      const rows = isDatabase
        ? await this.readDatabase(tableName)
        : await this.readPublicJson(tableName);
      if (DATABASE_ONLY.has(tableName) && rows.length === 0)
        this.logger.warn('PermissionMasterEmpty', 'getStaticMaster', {
          table: tableName,
          source: env.STATIC_MASTER_SOURCE,
        });
      return keep(assertUsable(tableName, rows), this.CACHE_TTL_MS);
    } catch (error) {
      const canUseJson = !last && isDatabase && !DATABASE_ONLY.has(tableName);
      this.logger[error instanceof UnusableMasterError ? 'error' : 'warn'](
        'StaticMasterUnavailable',
        'getStaticMaster',
        {
          table: tableName,
          source: env.STATIC_MASTER_SOURCE,
          using: last ? 'last_known' : canUseJson ? 'public_json' : 'none',
          error_message: error instanceof Error ? error.message : String(error),
        },
      );
      if (last) return keep(last.rows, this.RETRY_AFTER_MS);
      if (!canUseJson) throw error;
      return keep(
        assertUsable(tableName, await this.readPublicJson(tableName)),
        this.RETRY_AFTER_MS,
      );
    }
  }

  private async readDatabase(tableName: StaticMasterTable): Promise<Rows> {
    const reading = STATIC_MASTER_READERS[tableName](this.prisma.prisma);
    // 時間切れのあとに失敗しても、誰も受け取らない失敗としてプロセスを落とさない
    reading.catch(() => undefined);
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        reading,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(`DB did not answer in ${this.DB_TIMEOUT_MS} ms`),
              ),
            this.DB_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async readPublicJson(tableName: StaticMasterTable): Promise<Rows> {
    const directory = env.GCS_STATIC_MASTER_DIR_PATH.replace(/^\/+|\/+$/g, '');
    const [body] = await this.bucket
      .file(`${directory}/${tableName}.json`)
      .download();
    const document = JSON.parse(body.toString('utf8')) as {
      data?: unknown;
    } | null;
    if (!Array.isArray(document?.data))
      throw new Error(`${tableName}.json has no data array`);
    return document.data as Rows;
  }
}

/**
 * #2194 【設計】手元の値を置き換える前に、使える値かを確かめる。表の画面で必須の行を消しても、
 * 取り込み前の空の表へ切り替えても、API は最後に使えた値で動き続ける。
 * 権限の 3 表は空でも正しい（誰にも権限が無い）ので、そのまま従う。全員の権限を外す操作が効かなくなるため、
 * 前の値で続けない。取り込みの前に切り替えた場合も同じ見え方になるので、ログ（PermissionMasterEmpty）は残す。
 */
function assertUsable(tableName: StaticMasterTable, rows: Rows): Rows {
  if (tableName === 'config') {
    const parsed = remoteConfigSchema.safeParse(
      Object.fromEntries(
        (rows as TableRow<'config'>[]).map(({ key, value }) => [key, value]),
      ),
    );
    if (!parsed.success)
      throw new UnusableMasterError(
        `config is not usable: ${parsed.error.issues.map((issue) => `${issue.path.join('.')} ${issue.message}`).join(', ')}`,
      );
  } else if (!DATABASE_ONLY.has(tableName) && rows.length === 0) {
    throw new UnusableMasterError(`${tableName} has no rows`);
  }
  return rows;
}
