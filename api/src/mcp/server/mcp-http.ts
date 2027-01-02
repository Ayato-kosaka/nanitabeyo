import type { AuthInfo, McpHttpHandler } from '@modelcontextprotocol/server';
import type { Request as ExpressRequest, Response } from 'express';
import { env } from '../../core/config/env';

type WebResponse = globalThis.Response;

/** ブラウザから直接接続してよい画面。AI サービスはサーバーから接続するため、Origin を付けない */
function isAllowedOrigin(request: ExpressRequest): boolean {
  const { origin } = request.headers;
  if (!origin) return true;
  return [...env.CORS_ORIGIN, ...env.BUSINESS_CORS_ORIGIN].some((allowed) =>
    typeof allowed === 'string' ? allowed === origin : allowed.test(origin),
  );
}

/** SDK は Web 標準の Request / Response で動く。Express の要求を渡し、返事を書き戻す */
export async function serveMcp(
  handler: McpHttpHandler,
  request: ExpressRequest,
  response: Response,
  authInfo?: AuthInfo,
): Promise<void> {
  if (!isAllowedOrigin(request)) {
    response.status(403).json(rpcError('Origin is not allowed'));
    return;
  }
  const body = request.body as unknown;
  if (Array.isArray(body)) {
    response.status(400).json(rpcError('Batch requests are not supported'));
    return;
  }
  const closed = new AbortController();
  response.once('close', () => closed.abort());
  const reply = await handler.fetch(toWebRequest(request, closed.signal), {
    authInfo,
    // GET・DELETE では Express が空の本文を入れる
    parsedBody: request.method === 'POST' ? body : undefined,
  });
  await send(response, reply);
}

const rpcError = (message: string) => ({
  jsonrpc: '2.0',
  error: { code: -32600, message },
  id: null,
});

export async function send(
  response: Response,
  reply: WebResponse,
): Promise<void> {
  response.status(reply.status);
  reply.headers.forEach((value, name) => response.setHeader(name, value));
  response.setHeader('Cache-Control', 'no-store');
  // 中継が返事を溜めて、逐次の通知が届かなくなるのを防ぐ
  response.setHeader('X-Accel-Buffering', 'no');
  if (!reply.body) {
    response.end();
    return;
  }
  const reader = reply.body.getReader();
  response.once('close', () => void reader.cancel().catch(() => undefined));
  for (;;) {
    const { done, value } = await reader.read();
    if (done || response.destroyed) break;
    response.write(value);
  }
  response.end();
}
export function toWebRequest(
  request: ExpressRequest,
  signal?: AbortSignal,
): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined) headers.append(name, item);
    }
  }
  return new Request(new URL(request.originalUrl, 'http://mcp.internal'), {
    method: request.method,
    headers,
    signal,
  });
}
