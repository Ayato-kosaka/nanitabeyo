/**
 * #2194 本物の Postgres を使うテスト。`pnpm --filter api test:integration`
 * DB の用意と接続先の変え方は scripts/local-business/db.sh の先頭。
 */
module.exports = {
  rootDir: '../..',
  testRegex: 'test/integration/.*\\.int-spec\\.ts$',
  moduleFileExtensions: ['js', 'json', 'ts'],
  testEnvironment: 'node',
  // 型は `pnpm --filter api typecheck` が見る。ここで見ると 1 ファイルごとに十数秒かかる
  transform: { '^.+\\.ts$': ['ts-jest', { isolatedModules: true }] },
  moduleNameMapper: {
    '^src/(.*)$': '<rootDir>/src/$1',
    '^@shared/v1/(.*)$': '<rootDir>/../shared/api/v1/$1',
    '^@shared/(domain|contracts)/(.*)$': '<rootDir>/../shared/$1/$2',
  },
  // shared/ のファイルから見える所に zod などが無い環境（shared をビルドしていない手元）でも動くように
  modulePaths: ['<rootDir>/node_modules'],
  globalSetup: '<rootDir>/test/integration/support/global-setup.ts',
  setupFiles: ['<rootDir>/test/integration/support/env.ts'],
  testTimeout: 30_000,
  maxWorkers: 2,
};
