import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Storage } from '@google-cloud/storage';
import { remoteConfigSchema } from '../../../../shared/remoteConfig/remoteConfig.schema';
import type { PrismaService } from '../../prisma/prisma.service';
import { env } from '../config/env';
import type { AppLoggerService } from '../logger/logger.service';
import { ConfigPublisherService } from './config-publisher.service';
import { createLocalStorageClient } from './local-storage-client';

describe('ConfigPublisherService', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nb-config-publish-'));
  const path = join(directory, 'config.json');
  const read = () =>
    JSON.parse(readFileSync(path, 'utf8')) as {
      meta: Record<string, string>;
      data: { key: string; value: string }[];
    };
  let values: Record<string, string>;
  let storage: Storage;
  const logger = { warn: jest.fn(), error: jest.fn(), log: jest.fn() };
  const publish = () =>
    new ConfigPublisherService(
      storage,
      {
        prisma: {
          config: {
            findMany: () =>
              Promise.resolve(
                Object.entries(values).map(([key, value]) => ({
                  key,
                  value,
                  description: '社内向けの説明',
                  updated_at: new Date(0),
                  updated_by: 'someone',
                })),
              ),
          },
        },
      } as unknown as PrismaService,
      logger as unknown as AppLoggerService,
    ).publish();

  beforeEach(() => {
    rmSync(path, { force: true });
    storage = createLocalStorageClient(directory);
    values = Object.fromEntries(
      Object.entries(remoteConfigSchema.shape)
        .filter(([, type]) => !type.isOptional())
        .map(([key, type]) => [key, 'options' in type ? 'error' : '0']),
    );
    // env はテストのファイルごとに読み直されるので、ほかのテストには影響しない
    Object.assign(env, {
      STATIC_MASTER_SOURCE: 'database',
      STATIC_MASTER_PUBLISH_DIR_PATH: '/masters/',
      API_NODE_ENV: 'production',
    });
  });
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  it('キーと値だけを書き出し、説明と更新者は出さない', async () => {
    values.key_only_old_apps_read = '1';
    expect(await publish()).toBe('published');
    const { meta, data } = read();
    expect(data).toEqual(
      Object.entries(values).map(([key, value]) => ({ key, value })),
    );
    expect(meta.environment).toBe('production');
    expect(meta.version).toMatch(/^v\d{4}\.\d{2}\.\d{2}$/);
  });

  it('同じ値なら書かず、変われば変わったキーを残して書く', async () => {
    await publish();
    const first = readFileSync(path, 'utf8');
    expect(await publish()).toBe('unchanged');
    expect(readFileSync(path, 'utf8')).toBe(first);

    values.is_maintenance = 'true';
    expect(await publish()).toBe('published');
    expect(logger.log).toHaveBeenLastCalledWith('ConfigPublished', 'publish', {
      directory: 'masters',
      changed_keys: ['is_maintenance'],
    });
  });

  it('壊れた値があれば、公開中の JSON を変えずに失敗する', async () => {
    await publish();
    const before = readFileSync(path, 'utf8');
    values.v1_min_frontend_log_level = 'loud';
    await expect(publish()).rejects.toThrow('v1_min_frontend_log_level');
    delete values.v1_min_frontend_log_level;
    await expect(publish()).rejects.toThrow('v1_min_frontend_log_level');
    expect(readFileSync(path, 'utf8')).toBe(before);
  });

  it('スプレッドシートから書き出した JSON を引き継げるのは本番だけ', async () => {
    writeFileSync(path, JSON.stringify({ meta: { version: 'v1' }, data: [] }));
    env.API_NODE_ENV = 'development';
    await expect(publish()).rejects.toThrow('belongs to production');
    expect(read().data).toEqual([]);

    env.API_NODE_ENV = 'production';
    expect(await publish()).toBe('published');
    env.API_NODE_ENV = 'development';
    await expect(publish()).rejects.toThrow('belongs to production');
  });

  it('確かめてから書くまでに書き換えられていたら、上書きしない', async () => {
    await publish();
    values.is_maintenance = 'true';
    const local = createLocalStorageClient(directory);
    storage = {
      bucket: () => ({
        file: (name: string) => {
          const file = local.bucket('').file(name);
          return {
            exists: () => file.exists(),
            download: () => file.download(),
            getMetadata: () => Promise.resolve([{ generation: 1 }]),
            save: (body: string, options: object) => file.save(body, options),
          };
        },
      }),
    } as unknown as Storage;
    expect(await publish()).toBe('conflict');
    expect(read().data.find(({ key }) => key === 'is_maintenance')?.value).toBe(
      '0',
    );
  });

  it.each([
    ['書き出し先が無い', { STATIC_MASTER_PUBLISH_DIR_PATH: undefined }],
    ['JSON を読む設定に戻している', { STATIC_MASTER_SOURCE: 'gcs' }],
  ])('%s ときは何もしない', async (_, setting) => {
    Object.assign(env, setting);
    expect(await publish()).toBe('off');
    expect(existsSync(path)).toBe(false);
  });
});
