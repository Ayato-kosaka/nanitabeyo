import { execFileSync } from 'node:child_process';
import { databaseName } from './env';

/** API の接続は表の定義を変えられない。このファイル専用の DB を、作成したときと同じ接続で変更する */
export const alterAsOwner = (...statements: string[]) =>
  execFileSync(
    'psql',
    [
      '-X',
      '-q',
      '-v',
      'ON_ERROR_STOP=1',
      '-d',
      databaseName(),
      ...statements.flatMap((sql) => ['-c', `SET search_path TO dev; ${sql}`]),
    ],
    {
      env: {
        PGHOST: '/tmp',
        PGPORT: '55440',
        PGUSER: 'postgres',
        PGOPTIONS: '--client-min-messages=warning',
        ...process.env,
      },
    },
  );
