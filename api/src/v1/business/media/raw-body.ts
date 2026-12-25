import type { Request } from 'express';
import { unprocessable } from '../../../core/business';

type RefusalCode = Parameters<typeof unprocessable>[0];

/**
 * 画像や録音の本文をそのまま読む。
 *
 * 【設計】ミドルウェアで先に読むと、権限の無い相手の 20MB もメモリに載せてしまう。
 * 権限を確かめた後の、処理の中で読む。
 */
export async function readRawBody(
  request: Request,
  accepted: {
    types: readonly string[];
    maxBytes: number;
    unreadable: RefusalCode;
    tooLarge: RefusalCode;
  },
): Promise<Buffer> {
  const type = String(request.headers['content-type'] ?? '').split(';')[0];
  if (!accepted.types.includes(type))
    throw unprocessable(accepted.unreadable, 'content-type is not accepted');
  if (Number(request.headers['content-length'] ?? 0) > accepted.maxBytes)
    throw unprocessable(accepted.tooLarge);
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > accepted.maxBytes) throw unprocessable(accepted.tooLarge);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
