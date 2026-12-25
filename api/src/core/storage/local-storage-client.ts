import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import type { Storage } from '@google-cloud/storage';
import { env } from '../config/env';

/** 手元の起動と結合テストで、投稿と同じバケットの代わりに使うフォルダ。本番では必ず undefined */
export const localStorageDirectory =
  env.API_NODE_ENV === 'production' ? undefined : env.BUSINESS_MEDIA_LOCAL_DIR;

/** 署名の要らない手元の URL（`/v1/store-media` が返す）。手元のフォルダを使っていなければ null */
export const toLocalUrl = (url: URL): string | null =>
  localStorageDirectory &&
  env.BUSINESS_MEDIA_BASE_URL &&
  url.host === env.CDN_HOST
    ? `${env.BUSINESS_MEDIA_BASE_URL}${url.pathname}`
    : null;

/**
 * #2194 GCS のクライアントのうち、`StorageService` が使う操作だけを手元のフォルダで行う。
 *
 * 【設計】保存・縮小・表示の経路は本番と同じコードを通す。違うのは、いちばん外側のここだけ。
 */
export function createLocalStorageClient(root: string): Storage {
  const absolute = resolve(root);
  const fileOf = (path: string) => {
    const file = resolve(absolute, path);
    if (!file.startsWith(absolute + sep)) throw new Error('INVALID_PATH');
    return file;
  };
  const file = (path: string) => ({
    async save(data: string | Buffer) {
      await mkdir(dirname(fileOf(path)), { recursive: true });
      await writeFile(fileOf(path), data);
    },
    exists: () =>
      stat(fileOf(path)).then(
        () => [true],
        () => [false],
      ),
    download: async () => [await readFile(fileOf(path))],
    delete: () => rm(fileOf(path), { force: true }),
    /** 縮小の処理は URL から原本を読む。`fetch` で読める形で中身を渡す */
    getSignedUrl: async ({ action }: { action: string }) => {
      if (action !== 'read') throw new Error('LOCAL_STORAGE_READ_ONLY_URL');
      const data = await readFile(fileOf(path));
      return [
        `data:application/octet-stream;base64,${data.toString('base64')}`,
      ];
    },
  });
  const bucket = () => ({
    file,
    deleteFiles: ({ prefix }: { prefix: string }) =>
      rm(join(absolute, prefix), { recursive: true, force: true }),
  });
  return { bucket } as unknown as Storage;
}
