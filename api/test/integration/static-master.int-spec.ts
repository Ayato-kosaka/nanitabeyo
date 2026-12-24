import { randomUUID } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { env } from '../../src/core/config/env';
import { StaticMasterService } from '../../src/core/static-master/static-master.service';
import { remoteConfigSchema } from '../../../shared/remoteConfig/remoteConfig.schema';
import { startTestApi, type TestApi } from './support/api';
import { createTestUser } from './support/auth';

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

    // メンテナンス中も書き出す。起動直後に DB を読めないインスタンスは、この JSON で動く
    expect(await publish()).toMatchObject({
      status: 200,
      data: { outcome: 'published' },
    });
    expect(readFileSync(publicJson, 'utf8')).toContain(
      '{"key":"is_maintenance","value":"true"}',
    );
    await api.db.config.update({
      where: { key: 'is_maintenance' },
      data: { value: 'false' },
    });
  });

  it('管理用の権限は、付けたときも外したときも、5 分後の要求から DB の表に従う', async () => {
    const user = createTestUser({ hours: 5 });
    const manage = async () =>
      (
        await api.caller({ Authorization: `Bearer ${user.token}` })(
          'get',
          '/tools/dish-categories/popular-with-media',
        )
      ).status;
    // 前のテストで進めた時刻より後から始める
    let now = Date.now() + 60 * 60_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);

    // 3 表とも空なら、誰も通さない
    expect(await manage()).toBe(403);

    const role = { id: randomUUID(), name: 'admin', description: '管理者' };
    const permission = {
      id: randomUUID(),
      name: 'tools.dish-categories.popular-with-media',
      description: '画像の候補',
    };
    await api.db.roles.create({ data: role });
    await api.db.permissions.create({ data: permission });
    await api.db.role_permissions.create({
      data: { role_id: role.id, permission_id: permission.id },
    });
    await api.db.user_roles.create({
      data: { user_id: user.userId, role_id: role.id },
    });
    expect(await manage()).toBe(403);
    now += 5 * 60_000;
    expect(await manage()).toBe(200);

    await api.db.user_roles.deleteMany({ where: { user_id: user.userId } });
    now += 5 * 60_000;
    expect(await manage()).toBe(403);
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
