import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const SCRIPT = resolve(__dirname, '../../../../scripts/local-business/db.sh');

export const runDb = (
  command: 'template' | 'clone' | 'drop' | 'analyze' | 'url',
  name?: string,
): string =>
  execFileSync(SCRIPT, name ? [command, name] : [command], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim();
