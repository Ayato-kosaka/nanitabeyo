import { WEBHOOK_SECRET } from './delivery-env';
import { createServer, type IncomingHttpHeaders } from 'node:http';
import type { AddressInfo } from 'node:net';
import { signWebhook } from '../../../src/v1/partner/webhook-sender';
import type { Reply, TestApi } from './api';

export type Sent = { headers: IncomingHttpHeaders; body: any };
type Answer = {
  status: number;
  body?: object;
  headers?: Record<string, string>;
};
/** 受け付けた後に、応答を返さずに切断する */
export const CUT = 'cut';

/** 送信サービスの代わり。`answer` を差し替えなければ、すべて受け付ける */
export async function startProvider() {
  const emails: Sent[] = [];
  const provider = {
    emails,
    answer: undefined as
      | undefined
      | ((sent: Sent, count: number) => Promise<Answer | 'cut' | undefined>),
    reset() {
      emails.length = 0;
      provider.answer = undefined;
    },
    origin: '',
    close: () => new Promise((done) => server.close(done)),
  };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      void (async () => {
        const sent = {
          headers: request.headers,
          body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
        };
        emails.push(sent);
        const answer = await provider.answer?.(sent, emails.length);
        if (answer === CUT) return request.socket.destroy();
        const { status, body, headers } = answer ?? {
          status: 200,
          body: { id: idOf(sent) },
        };
        response.writeHead(status, {
          'content-type': 'application/json',
          ...headers,
        });
        response.end(JSON.stringify(body ?? {}));
      })();
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  provider.origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return provider;
}
/** 送信サービスが付ける番号。依頼の内容から決め、結果の通知でも同じものを使う */
export const idOf = ({ body }: Sent): string => `id-${messageIdOf({ body })}`;
export const messageIdOf = ({ body }: Pick<Sent, 'body'>): string =>
  body.tags.find((tag: { name: string }) => tag.name === 'message_id').value;

/** メールの結果の通知（署名つき） */
export function emailResult(
  api: TestApi,
  sent: Sent,
  type: string,
  options: { data?: object; atMs?: number; secret?: string } = {},
): Promise<Reply> {
  const { data = {}, atMs = Date.now(), secret = WEBHOOK_SECRET } = options;
  const tags = Object.fromEntries(
    sent.body.tags.map(({ name, value }: Record<string, string>) => [
      name,
      value,
    ]),
  );
  const body = {
    type,
    created_at: new Date(atMs).toISOString(),
    data: { email_id: idOf(sent), to: sent.body.to, tags, ...data },
  };
  const at = Math.floor(Date.now() / 1000);
  return api.caller({
    'svix-id': 'evt_1',
    'svix-timestamp': String(at),
    'svix-signature': signWebhook(secret, 'evt_1', at, JSON.stringify(body)),
  })('post', '/v1/webhooks/messages/resend', body);
}
