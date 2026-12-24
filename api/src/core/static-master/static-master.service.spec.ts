import { remoteConfigSchema } from '../../../../shared/remoteConfig/remoteConfig.schema';
import type { PrismaService } from '../../prisma/prisma.service';
import { env } from '../config/env';
import type { AppLoggerService } from '../logger/logger.service';
import { StaticMasterService } from './static-master.service';

const MINUTE = 60_000;
const stamp = { updated_at: new Date(0), updated_by: 'test' };

/** 必須の設定値が増えても直さずに済むように、スキーマから作る */
const configRows = (overrides: Record<string, string> = {}) =>
  Object.entries({
    ...Object.fromEntries(
      Object.entries(remoteConfigSchema.shape)
        .filter(([, type]) => !type.isOptional())
        .map(([key, type]) => [key, 'options' in type ? 'error' : '0']),
    ),
    ...overrides,
  }).map(([key, value]) => ({ key, value, description: null, ...stamp }));

const setup = (source: 'database' | 'gcs' = 'database') => {
  jest.replaceProperty(env, 'STATIC_MASTER_SOURCE', source);
  const json: Record<string, unknown[] | undefined> = {};
  const download = jest.fn((path: string) =>
    Promise.resolve([
      Buffer.from(
        JSON.stringify({ data: json[path.replace(/^.*\/|\.json$/g, '')] }),
      ),
    ]),
  );
  const storage = {
    bucket: () => ({
      file: (path: string) => ({
        download: () => download(path),
      }),
    }),
  };
  const db = Object.fromEntries(
    [
      'config',
      'permissions',
      'role_permissions',
      'user_roles',
      'prompt_families',
      'prompt_variants',
    ].map((table) => [table, { findMany: jest.fn() }]),
  );
  const logger = { warn: jest.fn(), error: jest.fn(), log: jest.fn() };
  const service = new StaticMasterService(
    storage as never,
    { prisma: db } as unknown as PrismaService,
    logger as unknown as AppLoggerService,
  );
  const maintenance = async () =>
    (await service.getStaticMaster('config')).find(
      ({ key }) => key === 'is_maintenance',
    )?.value;
  return { service, db, json, download, logger, maintenance };
};

describe('StaticMasterService', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('既定では、これまでどおり公開の JSON を読み、DB には触らない', async () => {
    const { db, json, maintenance } = setup('gcs');
    json.config = configRows({ is_maintenance: 'true' });
    expect(await maintenance()).toBe('true');
    expect(db.config.findMany).not.toHaveBeenCalled();
  });

  it('DB の行を、日付を文字列にして返す', async () => {
    const { service, db, download } = setup();
    db.user_roles.findMany.mockResolvedValue([
      { user_id: 'u', role_id: 'r', ...stamp },
    ]);
    expect(await service.getStaticMaster('user_roles')).toEqual([
      {
        user_id: 'u',
        role_id: 'r',
        updated_at: '1970-01-01T00:00:00.000Z',
        updated_by: 'test',
      },
    ]);
    expect(download).not.toHaveBeenCalled();
  });

  it('5 分間は読み直さず、過ぎたら新しい値になる', async () => {
    const { db, maintenance } = setup();
    db.config.findMany.mockResolvedValueOnce(
      configRows({ is_maintenance: 'false' }),
    );
    db.config.findMany.mockResolvedValueOnce(
      configRows({ is_maintenance: 'true' }),
    );
    expect(await maintenance()).toBe('false');
    jest.advanceTimersByTime(5 * MINUTE - 1);
    expect(await maintenance()).toBe('false');
    jest.advanceTimersByTime(1);
    expect(await maintenance()).toBe('true');
    expect(db.config.findMany).toHaveBeenCalledTimes(2);
  });

  it('同時に来た要求で、同じ表を 1 回しか読まない', async () => {
    const { db, maintenance } = setup();
    db.config.findMany.mockResolvedValue(configRows());
    await Promise.all([maintenance(), maintenance(), maintenance()]);
    expect(db.config.findMany).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['DB につながらない', () => Promise.reject(new Error('down'))],
    ['DB が答えない', () => new Promise(() => undefined)],
    ['必須の行が消えている', () => Promise.resolve(configRows().slice(1))],
    ['表が空', () => Promise.resolve([])],
  ])(
    '%s ときは、最後に読めた値で動き、30 秒後に読み直す',
    async (_, broken) => {
      const { db, json, maintenance, download } = setup();
      json.config = configRows({ is_maintenance: 'json' });
      db.config.findMany.mockResolvedValueOnce(
        configRows({ is_maintenance: 'true' }),
      );
      await maintenance();
      jest.advanceTimersByTime(5 * MINUTE);

      db.config.findMany.mockImplementationOnce(broken);
      const during = maintenance();
      await jest.advanceTimersByTimeAsync(3_000);
      expect(await during).toBe('true');
      expect(download).not.toHaveBeenCalled();

      db.config.findMany.mockResolvedValueOnce(
        configRows({ is_maintenance: 'false' }),
      );
      await jest.advanceTimersByTimeAsync(20_000);
      expect(await maintenance()).toBe('true');
      await jest.advanceTimersByTimeAsync(10_000);
      expect(await maintenance()).toBe('false');
    },
  );

  it('起動してから 1 度も読めていなければ、設定値とプロンプトは公開の JSON を使う', async () => {
    const { service, db, json, logger, maintenance } = setup();
    json.config = configRows({ is_maintenance: 'true' });
    json.prompt_families = [{ id: 'f' }];
    db.config.findMany.mockRejectedValue(new Error('down'));
    // 取り込む前の空の表へ切り替えてしまった場合も同じ
    db.prompt_families.findMany.mockResolvedValue([]);
    expect(await maintenance()).toBe('true');
    expect(await service.getStaticMaster('prompt_families')).toEqual([
      { id: 'f' },
    ]);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledTimes(1);
  });

  it.each(['permissions', 'role_permissions', 'user_roles'] as const)(
    '%s は公開の JSON へ戻らない（外した権限を復活させない）',
    async (table) => {
      const { service, db, json, download, logger } = setup();
      json[table] = [{ id: 'old' }];
      db[table].findMany.mockRejectedValueOnce(new Error('down'));
      await expect(service.getStaticMaster(table)).rejects.toThrow('down');
      expect(download).not.toHaveBeenCalled();

      // 全員の権限を外した状態は、正しい状態として扱う
      db[table].findMany.mockResolvedValue([]);
      expect(await service.getStaticMaster(table)).toEqual([]);
      // 取り込む前に切り替えたときも同じ見え方になるので、ログには残す
      expect(logger.warn).toHaveBeenLastCalledWith(
        'PermissionMasterEmpty',
        'getStaticMaster',
        { table, source: 'database' },
      );
    },
  );
});
