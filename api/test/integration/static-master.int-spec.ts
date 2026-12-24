import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { env } from '../../src/core/config/env';
import { StaticMasterService } from '../../src/core/static-master/static-master.service';
import { remoteConfigSchema } from '../../../shared/remoteConfig/remoteConfig.schema';
import { startTestApi, type TestApi } from './support/api';

/** 公開の JSON の代わり。env.ts が書いた、環境の記録が無い config.json が最初から入っている */
const publicJson = join(env.STATIC_MASTER_LOCAL_DIR!, 'config.json');

describe('読み取り専用マスタを DB から読む', () => {
  let api: TestApi;
  const publish = () =>
    api.caller()('post', '/internal/static-master/publish-config');
  const status = async () => (await api.caller()('get', '/health')).status;

  beforeAll(async () => {
    Object.assign(env, {
      STATIC_MASTER_SOURCE: 'database',
      STATIC_MASTER_PUBLISH_DIR_PATH: 'masters',
    });
    api = await startTestApi();
    await api.db.config.createMany({
      data: Object.entries({
        ...Object.fromEntries(
          Object.entries(remoteConfigSchema.shape)
            .filter(([, type]) => !type.isOptional())
            .map(([key, type]) => [key, 'options' in type ? 'error' : '1']),
        ),
        is_maintenance: 'false',
        v1_enable_prisma_query_logs: 'false',
        minimum_supported_version: '1.0.0',
        TOOLS_DISH_CATEGORIES_POPULAR_EXCLUDED_CATEGORY_IDS: 'Q1,Q2',
      }).map(([key, value]) => ({ key, value, description: '社内向けの説明' })),
    });
  });
  afterEach(() => jest.restoreAllMocks());
  afterAll(() => api.close());

  it('ほかの環境の JSON は上書きせず、自分の環境の JSON だけを書き出す', async () => {
    const before = readFileSync(publicJson, 'utf8');
    expect((await publish()).status).toBe(500);
    expect(readFileSync(publicJson, 'utf8')).toBe(before);

    rmSync(publicJson);
    expect(await publish()).toMatchObject({
      status: 200,
      data: { outcome: 'published' },
    });
    const published = readFileSync(publicJson, 'utf8');
    expect(published).toContain('"environment":"test"');
    expect(published).toContain('{"key":"is_maintenance","value":"false"}');
    expect(published).not.toContain('社内向けの説明');
    expect((await publish()).data).toEqual({ outcome: 'unchanged' });
  });

  it('DB の値を直すと、5 分後の要求から効き、だれが変えたかが残る', async () => {
    expect(await status()).toBe(200);
    await api.db.config.update({
      where: { key: 'is_maintenance' },
      data: { value: 'true' },
    });
    expect(await status()).toBe(200);
    const now = Date.now();
    jest.spyOn(Date, 'now').mockReturnValue(now + 5 * 60_000);
    expect(await status()).toBe(503);

    const [change, ...others] = await api.db.static_master_changes.findMany({
      where: { operation: 'UPDATE' },
    });
    expect(others).toEqual([]);
    expect(change).toMatchObject({
      table_name: 'config',
      before: { value: 'false' },
      after: { value: 'true' },
      changed_by: 'nb_api',
    });
  });

  it('スプレッドシートで使っていた用途のプロンプトを、DB から読める', async () => {
    await api.db.prompt_families.create({
      data: {
        id: 'family',
        name: '本番',
        description: '説明',
        purpose: 'dish_category_recommendations',
        weight: 1,
      },
    });
    const [family] = await api
      .get(StaticMasterService)
      .getStaticMaster('prompt_families');
    expect(family).toMatchObject({
      id: 'family',
      purpose: 'dish_category_recommendations',
    });
  });
});
