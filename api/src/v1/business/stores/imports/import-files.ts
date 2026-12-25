import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Injectable } from '@nestjs/common';
import { IMPORT_LIMITS } from '@shared/domain/import';
import type { Request } from 'express';
import { unprocessable } from '../../../../core/business';
import { env } from '../../../../core/config/env';
import { StorageService } from '../../../../core/storage/storage.service';

/** 手元と試験では、外の保管庫の代わりにこのフォルダへ置く */
const localDirectory =
  env.API_NODE_ENV === 'test' || env.BUSINESS_MEDIA_LOCAL_DIR
    ? join(env.BUSINESS_MEDIA_LOCAL_DIR ?? tmpdir(), 'store-imports')
    : null;
const isLocal = localDirectory !== null && env.API_NODE_ENV !== 'production';

/**
 * #2194 取り込むファイルと、実行中の計画。客の氏名と連絡先が入るため、非公開のバケットに置き、
 * 取り消しの期限（14 日）で削除する。URL は発行しない。
 */
@Injectable()
export class ImportFiles {
  constructor(private readonly storage: StorageService) {}

  /** 権限を確かめた後のハンドラの中で読む。先に読むと、権限の無い相手の 20MB もメモリに載る */
  async take(request: Request): Promise<Buffer> {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request as AsyncIterable<Buffer>) {
      bytes += chunk.length;
      if (bytes > IMPORT_LIMITS.maxBytes) throw notAccepted('too_large');
      chunks.push(chunk);
    }
    if (bytes === 0) throw notAccepted('empty');
    return Buffer.concat(chunks);
  }

  pathOf = (storeId: string, jobId: string) =>
    `${env.API_NODE_ENV}/store-imports/${storeId}/${jobId}`;

  async write(path: string, buffer: Buffer): Promise<void> {
    if (!isLocal) {
      await this.storage.uploadFileAtPath({
        buffer,
        mimeType: 'application/octet-stream',
        fullPath: path,
        overwriteIfExists: true,
      });
      return;
    }
    const file = join(localDirectory, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, buffer);
  }

  async read(path: string): Promise<Buffer | null> {
    if (!isLocal) return this.storage.readFile(path);
    const file = join(localDirectory, path);
    return existsSync(file) ? readFile(file) : null;
  }

  /** 削除できたか。保管庫の失敗は例外ではなく false で返る */
  async remove(path: string): Promise<boolean> {
    if (!isLocal) return this.storage.deleteFileIfExists(path);
    await rm(join(localDirectory, path), { force: true });
    return true;
  }
}

export const notAccepted = (reason: string, actual?: number) =>
  unprocessable('IMPORT_FILE_NOT_ACCEPTED', undefined, {
    reason,
    ...(actual === undefined ? {} : { actual }),
  });
