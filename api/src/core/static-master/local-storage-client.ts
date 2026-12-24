import { access, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Storage } from '@google-cloud/storage';

/**
 * #2194 GCS の代わりに手元のディレクトリから JSON を読む（手元の起動・結合テスト用）。
 * StaticMasterService が使う `bucket().file().exists() / download()` だけを持つ。
 */
export function createLocalStorageClient(directory: string): Storage {
  const bucket = () => ({
    file: (objectPath: string) => {
      const path = join(directory, basename(objectPath));
      return {
        exists: async () => [
          await access(path).then(
            () => true,
            () => false,
          ),
        ],
        download: async () => [await readFile(path)],
      };
    },
  });
  return { bucket } as unknown as Storage;
}
