import { WebSocket } from 'ws';
import type { LiveProvider } from './live-config';
import {
  LIVE_AUDIO_RATE,
  type LiveEvent,
  type LiveSetup,
  type LiveToolReply,
} from './protocol';

/** つながるまで待つ長さ。電話の相手を黙らせておける長さで決める */
const CONNECT_TIMEOUT_MS = 5_000;
/** まとめて送る長さ。1 フレーム（20 ミリ秒）ずつ送ると、包みのほうが大きくなる */
const CHUNK_BYTES = ((LIVE_AUDIO_RATE * 2) / 1000) * 40;

export type ModelListener = {
  onEvent: (event: LiveEvent) => void;
  /** 相手から切れた。こちらから close したときは呼ばない */
  onLost: (code: string) => void;
};

/** #2194 音声モデルとの 1 本の接続。会社ごとの形は provider.protocol が持つ */
export class ModelConnection {
  private pending: Buffer[] = [];
  private pendingBytes = 0;
  private isClosed = false;

  private constructor(
    readonly provider: LiveProvider,
    private readonly socket: WebSocket,
  ) {}

  /** 設定を受け取ってもらえるまで待つ。つながらなければ例外（呼ぶ側が次のつなぎ先を試す） */
  static async open(
    provider: LiveProvider,
    setup: Pick<LiveSetup, 'instructions' | 'tools'>,
    listener: ModelListener,
  ): Promise<ModelConnection> {
    const { protocol, model, voiceName, url, headers } = provider;
    const socket = new WebSocket(url, {
      headers: { ...headers },
      handshakeTimeout: CONNECT_TIMEOUT_MS,
      maxPayload: 4 * 1024 * 1024,
    });
    const connection = new ModelConnection(provider, socket);
    await new Promise<void>((resolve, reject) => {
      let isReady = false;
      const fail = (code: string) => {
        connection.close();
        reject(new Error(code));
      };
      const timer = setTimeout(() => fail('timeout'), CONNECT_TIMEOUT_MS);
      socket.on('open', () =>
        connection.write(protocol.setup({ ...setup, model, voiceName })),
      );
      socket.on('message', (data: Buffer) => {
        for (const event of protocol.parse(parseJson(data))) {
          if (event.type === 'ready') {
            // 設定を送り直したときの返事は、初めの 1 回だけを «つながった» とする
            if (isReady) continue;
            isReady = true;
            clearTimeout(timer);
            resolve();
          } else if (!isReady && event.type === 'error') fail(event.code);
          else if (isReady && !connection.isClosed) listener.onEvent(event);
        }
      });
      const lost = (code: string) => {
        clearTimeout(timer);
        if (connection.isClosed) return;
        connection.isClosed = true;
        if (isReady) listener.onLost(code);
        else reject(new Error(code));
      };
      socket.on('close', (code) => lost(`closed_${code}`));
      // エラーの本文には宛先が入ることがあるので、種類だけを残す
      socket.on('error', (error: NodeJS.ErrnoException) => {
        lost(error.code ?? 'socket_error');
        socket.terminate();
      });
    });
    return connection;
  }

  /** 客の声 */
  hear(pcm: Buffer): void {
    this.pending.push(pcm);
    this.pendingBytes += pcm.length;
    if (this.pendingBytes < CHUNK_BYTES) return;
    const audio = Buffer.concat(this.pending);
    this.pending = [];
    this.pendingBytes = 0;
    this.write(this.provider.protocol.audio(audio.toString('base64')));
  }

  say(text: string): void {
    this.provider.protocol.say(text).forEach((message) => this.write(message));
  }

  reply(replies: readonly LiveToolReply[]): void {
    this.provider.protocol
      .toolReplies(replies)
      .forEach((message) => this.write(message));
  }

  cut(itemId: string, playedMs: number): void {
    this.provider.protocol
      .cut(itemId, playedMs)
      .forEach((message) => this.write(message));
  }

  close(): void {
    this.isClosed = true;
    if (this.socket.readyState === WebSocket.CONNECTING)
      this.socket.terminate();
    else this.socket.close(1000);
  }

  private write(message: object): void {
    if (this.socket.readyState === WebSocket.OPEN)
      this.socket.send(JSON.stringify(message));
  }
}

function parseJson(data: Buffer): unknown {
  try {
    return JSON.parse(data.toString('utf8'));
  } catch {
    return null;
  }
}
