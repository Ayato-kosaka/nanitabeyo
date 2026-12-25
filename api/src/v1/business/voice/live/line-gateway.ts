import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  type BeforeApplicationShutdown,
  Injectable,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { LINE_PATH } from '@shared/contracts/voice';
import { type WebSocket, WebSocketServer } from 'ws';
import { readLineMessage } from './call-line';
import { LiveCallsService } from './live-calls.service';
import { at, textAt } from './protocol';

const PATH = new RegExp(
  `^${LINE_PATH}/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$`,
);
/** 合言葉が届くまで待つ長さ */
const HELLO_MS = 5_000;
/** 合言葉を出していない接続を、同時にいくつまで待つか */
const MAX_STRANGERS = 100;

/**
 * #2194 音声の線の受け口（`wss://…/v1/voice/line/:callId`）。画面と電話の会社の両方がここへつなぐ。
 *
 * 【設計】HTTP の口ではないので、鍵の確認（guard）も記録（interceptor）も通らない。
 * 最初の知らせの合言葉が合うまでは何も始めず、合わなければ理由を言わずに切る。
 */
@Injectable()
export class LineGateway
  implements OnApplicationBootstrap, BeforeApplicationShutdown
{
  private readonly sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 64 * 1024,
  });
  private strangers = 0;

  constructor(
    private readonly host: HttpAdapterHost,
    private readonly lives: LiveCallsService,
  ) {}

  onApplicationBootstrap(): void {
    // HTTP を開かずに動かす道具（スクリプト）では、受け口が無い
    const server = this.host.httpAdapter?.getHttpServer() as Server | undefined;
    server?.on('upgrade', (request, socket, head) =>
      this.receive(request, socket, head),
    );
  }

  beforeApplicationShutdown(): void {
    for (const socket of this.sockets.clients) socket.terminate();
  }

  private receive(request: IncomingMessage, socket: Duplex, head: Buffer) {
    const callId = PATH.exec((request.url ?? '').split('?')[0])?.[1];
    if (!callId || this.strangers >= MAX_STRANGERS) return socket.destroy();
    this.sockets.handleUpgrade(request, socket, head, (line) =>
      this.greet(callId, line),
    );
  }

  private greet(callId: string, line: WebSocket): void {
    this.strangers += 1;
    let isKnown = false;
    const know = () => {
      if (!isKnown) this.strangers -= 1;
      isKnown = true;
    };
    const timer = setTimeout(() => line.terminate(), HELLO_MS);
    line.on('close', () => {
      clearTimeout(timer);
      know();
    });
    line.on('error', () => line.terminate());
    line.once('message', (data: Buffer, isBinary: boolean) => {
      clearTimeout(timer);
      know();
      const hello = isBinary ? null : readLineMessage(data);
      const ticket = textAt(hello, 'ticket');
      if (at(hello, 'event') !== 'websocket:connected' || !ticket)
        return line.terminate();
      this.lives.attach(callId, ticket, line).then(
        (isAttached) => !isAttached && line.terminate(),
        () => line.terminate(),
      );
    });
  }
}
