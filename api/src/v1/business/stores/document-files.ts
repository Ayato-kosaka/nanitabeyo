import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Injectable } from '@nestjs/common';
import type { Request } from 'express';
import { unprocessable } from '../../../core/business';
import { env } from '../../../core/config/env';
import { StorageService } from '../../../core/storage/storage.service';

const MAX_BYTES = 10 * 1024 * 1024;
/** 申告された種類は信じない。先頭のバイトで決める */
const TYPES = [
  {
    mimeType: 'application/pdf',
    extension: 'pdf',
    magic: [0x25, 0x50, 0x44, 0x46],
  },
  { mimeType: 'image/jpeg', extension: 'jpg', magic: [0xff, 0xd8, 0xff] },
  { mimeType: 'image/png', extension: 'png', magic: [0x89, 0x50, 0x4e, 0x47] },
] as const;
/** 手元と試験では、外の保管庫の代わりにこのフォルダへ置く */
const localDirectory =
  env.API_NODE_ENV === 'test' || env.BUSINESS_MEDIA_LOCAL_DIR
    ? join(env.BUSINESS_MEDIA_LOCAL_DIR ?? tmpdir(), 'store-documents')
    : null;
const isLocal = localDirectory !== null && env.API_NODE_ENV !== 'production';

/**
 * #2194 本人確認の書類。営業許可証には個人の名前と住所が載るので、公開用のバケットには置かない。
 * 見られるのは運営だけで、30 日で消す。
 */
@Injectable()
export class DocumentFiles {
  constructor(private readonly storage: StorageService) {}

  /** 権限を確かめた後のハンドラの中で読む。先に読むと、鍵の無い相手の 10MB もメモリに載る */
  async take(storeId: string, request: Request): Promise<string> {
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request as AsyncIterable<Buffer>) {
      bytes += chunk.length;
      if (bytes > MAX_BYTES) {
        throw unprocessable('DOCUMENT_NOT_ACCEPTED', undefined, {
          reason: 'too_large',
        });
      }
      chunks.push(chunk);
    }
    const buffer = Buffer.concat(chunks);
    const type = TYPES.find(({ magic }) =>
      magic.every((byte, index) => buffer[index] === byte),
    );
    if (!type) {
      throw unprocessable('DOCUMENT_NOT_ACCEPTED', undefined, {
        reason: 'unknown_type',
      });
    }
    const path = `${env.API_NODE_ENV}/store-documents/${storeId}/${randomUUID()}.${type.extension}`;
    if (isLocal) {
      const file = join(localDirectory, path);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, buffer);
    } else {
      await this.storage.uploadFileAtPath({
        buffer,
        mimeType: type.mimeType,
        fullPath: path,
      });
    }
    return path;
  }

  /** 運営が開くための短い期限の URL。手元では中身をそのまま渡す */
  async open(path: string): Promise<string | null> {
    if (!isLocal) return this.storage.generateSignedUrl(path, 300);
    const file = join(localDirectory, path);
    if (!existsSync(file)) return null;
    const type = TYPES.find(({ extension }) => path.endsWith(extension));
    const body = (await readFile(file)).toString('base64');
    return `data:${type?.mimeType};base64,${body}`;
  }

  /** 削除できたか。保管庫の失敗は例外ではなく false で返る */
  async remove(path: string): Promise<boolean> {
    if (!isLocal) return this.storage.deleteFileIfExists(path);
    await rm(join(localDirectory, path), { force: true });
    return true;
  }
}
