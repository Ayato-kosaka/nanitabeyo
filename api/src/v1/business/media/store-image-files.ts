import { existsSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { type Bucket, Storage } from '@google-cloud/storage';
import { Injectable } from '@nestjs/common';
import { type StoreImage, storeImageOf } from '@shared/domain/storeImage';
import { env } from '../../../core/config/env';

/** 手元で動かしているときの置き場所。本番では必ず undefined */
const localDirectory =
  env.API_NODE_ENV === 'production' ? undefined : env.BUSINESS_MEDIA_LOCAL_DIR;
const baseUrl = env.BUSINESS_MEDIA_BASE_URL ?? `https://${env.CDN_PUBLIC_HOST}`;

/** DB の `image_path` → 画面が使う URL。形の違う値は «写真なし» */
export const toStoreImage = (path: string | null): StoreImage | null =>
  storeImageOf(path, baseUrl);

/**
 * #2194 店が上げた画像の置き場所（本番は公開用のバケット、手元はフォルダ）。差し替えの口はここだけ。
 *
 * 【設計】非公開のバケット + 署名つき URL にしない。署名は秒ごとに変わるので、品 200 のメニューを
 * 開くたびに 200 枚を取り直すことになる。店が客に見せるために上げた画像なので公開でよく、
 * 名前は当てられない ID にして、上書きもしない（1 年キャッシュできる）。
 */
@Injectable()
export class StoreImageFiles {
  private publicBucket?: Bucket;

  async save(path: string, buffer: Buffer): Promise<void> {
    if (localDirectory) {
      const file = join(localDirectory, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, buffer);
      return;
    }
    await this.bucket()
      .file(path)
      .save(buffer, {
        resumable: false,
        contentType: 'image/webp',
        metadata: { cacheControl: 'public, max-age=31536000, immutable' },
      });
  }

  /** 1 枚ぶん（すべての大きさ）を消す。無くてもよい */
  async remove(directory: string): Promise<void> {
    if (localDirectory) {
      await rm(join(localDirectory, directory), {
        recursive: true,
        force: true,
      });
      return;
    }
    await this.bucket().deleteFiles({ prefix: `${directory}/`, force: true });
  }

  /** 手元の画像を返す口が使う。本番と、置き場所の外を指すものは null */
  localFile(path: string): string | null {
    if (!localDirectory) return null;
    const root = resolve(localDirectory);
    const file = resolve(root, path);
    return file.startsWith(root + sep) && existsSync(file) ? file : null;
  }

  /** 手元の環境で、端末から直接送信されたファイルの保存先。店舗の素材の場所だけを認める */
  localUploadFile(path: string): string | null {
    if (!localDirectory) return null;
    const root = resolve(localDirectory, `${env.API_NODE_ENV}/store-uploads`);
    const file = resolve(localDirectory, path);
    return file.startsWith(root + sep) ? file : null;
  }

  private bucket(): Bucket {
    this.publicBucket ??= new Storage(
      env.API_NODE_ENV === 'production'
        ? {}
        : {
            projectId: env.GCP_PROJECT,
            credentials: JSON.parse(
              Buffer.from(
                env.GCS_DEV_SERVICE_ACCOUNT_BASE64 ?? '',
                'base64',
              ).toString('utf-8'),
            ),
          },
    ).bucket(env.GCS_BUCKET_PUBLIC_NAME);
    return this.publicBucket;
  }
}
