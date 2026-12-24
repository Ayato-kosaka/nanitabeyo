import { Inject, Injectable } from '@nestjs/common';
import type { File, Storage } from '@google-cloud/storage';
import { remoteConfigSchema } from '../../../../shared/remoteConfig/remoteConfig.schema';
import { PrismaService } from '../../prisma/prisma.service';
import { env } from '../config/env';
import { AppLoggerService } from '../logger/logger.service';
import { STATIC_MASTER_CLIENT } from './static-master.constants';
import { STATIC_MASTER_READERS } from './static-master.database';

type PublishedConfig = {
  meta: { version: string; updated_at: string; environment: string };
  data: { key: string; value: string }[];
};

export type PublishOutcome =
  /** 書き出さない設定になっている */
  | 'off'
  /** 公開中の値と同じ */
  | 'unchanged'
  | 'published'
  /** 確かめてから書くまでの間に、ほかの処理が書き換えた。次の回に任せる */
  | 'conflict';

/**
 * #2194 【設計】DB の config を、配布済みのアプリが読む公開の JSON（CDN の config.json）へ書き出す。
 *
 * - 公開するのは config の `key` と `value` だけ。`description` は社内向けの説明なので出さない。
 *   権限・プロンプトの表は、この処理からは出せない（表の名前を受け取らない）。
 * - 行は選別しない。スキーマから外した設定値も、古い版のアプリはまだ読んでいる。
 * - 値が 1 つでも壊れていれば書かない。アプリは CDN の値をそのまま使うので、配ると直すまで最長 1 時間戻せない。
 * - `STATIC_MASTER_SOURCE=gcs` へ戻している間は書かない。戻した先の JSON を DB の値で上書きしないため。
 */
@Injectable()
export class ConfigPublisherService {
  constructor(
    @Inject(STATIC_MASTER_CLIENT) private readonly storage: Storage,
    private readonly prisma: PrismaService,
    private readonly logger: AppLoggerService,
  ) {}

  async publish(): Promise<PublishOutcome> {
    const directory = env.STATIC_MASTER_PUBLISH_DIR_PATH?.replace(
      /^\/+|\/+$/g,
      '',
    );
    if (!directory || env.STATIC_MASTER_SOURCE !== 'database') return 'off';

    const rows = await STATIC_MASTER_READERS.config(this.prisma.prisma);
    const data = rows.map(({ key, value }) => ({ key, value }));
    this.assertValid(data);

    const file = this.storage
      .bucket(env.GCS_BUCKET_PUBLIC_NAME)
      .file(`${directory}/config.json`);
    const current = await readCurrent(file);
    this.assertOwnFile(current, directory);
    if (
      current?.document?.meta?.environment === env.API_NODE_ENV &&
      JSON.stringify(current.document.data) === JSON.stringify(data)
    )
      return 'unchanged';

    const now = new Date().toISOString();
    const document: PublishedConfig = {
      meta: {
        version: `v${now.slice(0, 10).replaceAll('-', '.')}`,
        updated_at: now,
        environment: env.API_NODE_ENV,
      },
      data,
    };
    try {
      await file.save(JSON.stringify(document), {
        resumable: false,
        contentType: 'application/json',
        metadata: { cacheControl: 'public,max-age=3600' },
        // 確かめたときの版のままなら書く（0 は「まだ無いなら」）
        preconditionOpts: { ifGenerationMatch: current?.generation ?? 0 },
      });
    } catch (error) {
      if ((error as { code?: number }).code !== 412) throw error;
      this.logger.warn('ConfigPublishConflict', 'publish', { directory });
      return 'conflict';
    }
    this.logger.log('ConfigPublished', 'publish', {
      directory,
      changed_keys: changedKeys(current?.document?.data, data),
    });
    return 'published';
  }

  private assertValid(data: PublishedConfig['data']) {
    const parsed = remoteConfigSchema.safeParse(
      Object.fromEntries(data.map(({ key, value }) => [key, value])),
    );
    if (parsed.success) return;
    const reasons = parsed.error.issues.map(
      (issue) => `${issue.path.join('.')} ${issue.message}`,
    );
    this.logger.error('ConfigNotPublishable', 'publish', { reasons });
    throw new Error(`config is not publishable: ${reasons.join(', ')}`);
  }

  /**
   * #2194 【設計】ほかの環境の JSON を上書きしない。スプレッドシートの頃は本番と開発が同じ 1 つの JSON を
   * 読んでいたので、開発の設定をそのままにして動かすと、本番のアプリへ開発の値を配ってしまう。
   * 環境の記録が無い JSON（スプレッドシートからの書き出し）を引き継げるのは本番だけ。
   */
  private assertOwnFile(
    current: Awaited<ReturnType<typeof readCurrent>>,
    directory: string,
  ) {
    if (!current) return;
    const owner = current.document?.meta?.environment ?? 'production';
    if (owner === env.API_NODE_ENV) return;
    this.logger.error('ConfigPublishRefused', 'publish', { directory, owner });
    throw new Error(`${directory}/config.json belongs to ${owner}`);
  }
}

/** 公開中の JSON。読めない中身（書きかけ・手での編集）は「値が違う」と同じに扱い、書き直す */
async function readCurrent(file: File) {
  const [exists] = await file.exists();
  if (!exists) return null;
  const [metadata] = await file.getMetadata();
  const [body] = await file.download();
  let document: Partial<PublishedConfig> | null = null;
  try {
    document = JSON.parse(body.toString('utf8')) as Partial<PublishedConfig>;
  } catch {
    // document は null のまま
  }
  return { generation: Number(metadata.generation), document };
}

const changedKeys = (
  before: PublishedConfig['data'] | undefined,
  after: PublishedConfig['data'],
) => {
  const old = new Map((before ?? []).map(({ key, value }) => [key, value]));
  const removed = new Set(old.keys());
  const changed = after.flatMap(({ key, value }) => {
    removed.delete(key);
    return old.get(key) === value ? [] : [key];
  });
  return [...changed, ...removed];
};
