import { access, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Storage } from '@google-cloud/storage';

/**
 * #2194 GCS の代わりに手元のディレクトリの JSON を読み書きする（手元の起動・結合テスト用）。
 * このモジュールが使う `bucket().file()` の操作だけを持つ。版（generation）はファイルの更新時刻で代用する。
 */
export function createLocalStorageClient(directory: string): Storage {
  const bucket = () => ({
    file: (objectPath: string) => {
      const path = join(directory, basename(objectPath));
      const generation = () =>
        stat(path).then(
          ({ mtimeMs }) => Math.trunc(mtimeMs * 1000),
          () => 0,
        );
      return {
        exists: async () => [
          await access(path).then(
            () => true,
            () => false,
          ),
        ],
        download: async () => [await readFile(path)],
        getMetadata: async () => [{ generation: await generation() }],
        save: async (
          body: string,
          options?: { preconditionOpts?: { ifGenerationMatch?: number } },
        ) => {
          const expected = options?.preconditionOpts?.ifGenerationMatch;
          if (expected !== undefined && expected !== (await generation()))
            throw Object.assign(new Error('Precondition Failed'), {
              code: 412,
            });
          await writeFile(path, body);
        },
      };
    },
  });
  return { bucket } as unknown as Storage;
}
