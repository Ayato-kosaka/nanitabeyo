import { BusinessTransaction } from '../../src/core/business';
import { startTestApi, type TestApi } from './support/api';

let api: TestApi;
beforeAll(async () => {
  api = await startTestApi();
});
afterAll(() => api?.close());

/** DB 側から自分の接続を切る。DB の再起動や接続の打ち切りと同じ形で失敗する */
const loseConnection = () =>
  api
    .get(BusinessTransaction)
    .run((tx) => tx.$executeRaw`SELECT pg_terminate_backend(pg_backend_pid())`);
const write = () =>
  api
    .get(BusinessTransaction)
    .run((tx) => tx.$queryRaw<{ ok: number }[]>`SELECT 1 AS ok`);

it('処理の途中で DB の接続が切れても、API を再起動せずに次の処理が成功する', async () => {
  await expect(loseConnection()).rejects.toThrow();
  await expect(write()).resolves.toEqual([{ ok: 1 }]);
});
