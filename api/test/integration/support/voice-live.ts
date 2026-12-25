import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type RawData, WebSocket, WebSocketServer } from 'ws';

/**
 * #2194 音声モデルと電話回線の代役。本物の会社へは 1 度もつながない。
 *
 * 【設計】音声の中身は «鳴っているか・静かか» だけを見る。客が n 回目に話した言葉は、台本の n 行目とする。
 * 文字を音に埋め込むと、本物では起きない «必ず正しく聞き取れる» 音声の試験になってしまう。
 */
const RATE = 24_000;
const FRAME_BYTES = (RATE * 2 * 20) / 1000;
const tone = (ms: number, level: number): Buffer => {
  const pcm = Buffer.alloc(Math.round((RATE * 2 * ms) / 1000 / 2) * 2);
  for (let i = 0; i < pcm.length; i += 2)
    pcm.writeInt16LE((i / 2) % 40 < 20 ? level : -level, i);
  return pcm;
};
const isLoud = (pcm: Buffer): boolean => {
  for (let i = 0; i + 1 < pcm.length; i += 2)
    if (Math.abs(pcm.readInt16LE(i)) > 3_000) return true;
  return false;
};

export type ModelIo = {
  say: (text: string) => void;
  /** 道具を呼び、返事を待つ */
  call: (name: string, args?: object) => Promise<any>;
  /** 相手から切る */
  drop: () => void;
};
export type Line = {
  /** 客が話した言葉（文字起こしに出る） */
  text: string;
  /** その言葉を聞いたモデルがすること */
  then: (model: ModelIo) => Promise<unknown> | void;
};

export type MockModel = {
  origin: string;
  /** つながった順の会社の名前 */
  connections: string[];
  setups: any[];
  /** これから客が話す言葉 */
  lines: Line[];
  /** つなごうとしても断る会社 */
  down: Set<string>;
  close: () => Promise<void>;
};

/** 1 文字を読む長さ。試験を早く終えるため、本物より短い */
const MS_PER_CHAR = Number(process.env.MOCK_MS_PER_CHAR ?? 3);

export async function startMockModel(port = 0): Promise<MockModel> {
  const server = createServer();
  const sockets = new WebSocketServer({ noServer: true });
  const mock: MockModel = {
    origin: '',
    connections: [],
    setups: [],
    lines: [],
    down: new Set(),
    close: () => {
      for (const socket of sockets.clients) socket.terminate();
      return closeServer(server);
    },
  };
  server.on('upgrade', (request, socket, head) => {
    const provider = request.url?.includes('BidiGenerateContent')
      ? 'gemini'
      : 'openai';
    if (mock.down.has(provider)) return socket.destroy();
    sockets.handleUpgrade(request, socket, head, (ws) =>
      serveModel(mock, provider, ws),
    );
  });
  mock.origin = `ws://127.0.0.1:${await listen(server, port)}`;
  return mock;
}

function serveModel(mock: MockModel, provider: string, ws: WebSocket) {
  mock.connections.push(provider);
  const isGemini = provider === 'gemini';
  const send = (message: object) => ws.send(JSON.stringify(message));
  const waiting = new Map<string, (result: unknown) => void>();
  let speakingUntilMs = 0;
  let isCallerLoud = false;
  let quietMs = 0;
  let items = 0;

  const speak = (text: string) => {
    if (typeof text !== 'string') throw new Error('モデルに言う文が無い');
    items += 1;
    const itemId = `item_${items}`;
    const pcm = tone(text.length * MS_PER_CHAR, 800);
    speakingUntilMs =
      Math.max(Date.now(), speakingUntilMs) + text.length * MS_PER_CHAR;
    for (let at = 0; at < pcm.length; at += FRAME_BYTES * 5) {
      const data = pcm.subarray(at, at + FRAME_BYTES * 5).toString('base64');
      if (isGemini)
        send({
          serverContent: {
            modelTurn: { parts: [{ inlineData: { data } }] },
          },
        });
      else
        send({
          type: 'response.output_audio.delta',
          item_id: itemId,
          delta: data,
        });
    }
    if (isGemini) {
      // 文字起こしは、いくつかに分かれて届く
      const half = Math.ceil(text.length / 2);
      for (const part of [text.slice(0, half), text.slice(half)])
        if (part)
          send({ serverContent: { outputTranscription: { text: part } } });
      send({
        serverContent: { turnComplete: true },
        usageMetadata: {
          promptTokensDetails: [{ modality: 'AUDIO', tokenCount: 100 }],
          responseTokensDetails: [{ modality: 'AUDIO', tokenCount: 50 }],
        },
      });
    } else {
      send({ type: 'response.output_audio_transcript.delta', delta: text });
      send({
        type: 'response.done',
        response: {
          status: 'completed',
          output: [],
          usage: {
            input_token_details: { audio_tokens: 100, text_tokens: 0 },
            output_token_details: { audio_tokens: 50, text_tokens: 0 },
          },
        },
      });
    }
  };
  const io: ModelIo = {
    say: speak,
    drop: () => ws.close(1011),
    call: (name, args = {}) => {
      const id = randomUUID();
      const done = new Promise((resolve) => waiting.set(id, resolve));
      if (isGemini) send({ toolCall: { functionCalls: [{ id, name, args }] } });
      else
        send({
          type: 'response.done',
          response: {
            status: 'completed',
            output: [
              {
                type: 'function_call',
                call_id: id,
                name,
                arguments: JSON.stringify(args),
              },
            ],
          },
        });
      return done;
    },
  };
  const verbatim = (text: string) => {
    const said = /「(.+)」$/s.exec(text)?.[1];
    if (said) speak(said);
  };
  const hear = (pcm: Buffer) => {
    const ms = (pcm.length / 2 / RATE) * 1000;
    if (isLoud(pcm)) {
      quietMs = 0;
      if (isCallerLoud) return;
      isCallerLoud = true;
      if (!isGemini) send({ type: 'input_audio_buffer.speech_started' });
      else if (speakingUntilMs > Date.now())
        send({ serverContent: { interrupted: true } });
      speakingUntilMs = 0;
      return;
    }
    quietMs += ms;
    if (!isCallerLoud || quietMs < 100) return;
    isCallerLoud = false;
    const line = mock.lines.shift();
    if (!line) return;
    if (isGemini)
      send({ serverContent: { inputTranscription: { text: line.text } } });
    else
      send({
        type: 'conversation.item.input_audio_transcription.completed',
        transcript: line.text,
      });
    void line.then(io);
  };

  ws.on('message', (data: RawData) => {
    const message = JSON.parse((data as Buffer).toString('utf8'));
    if (message.setup) {
      mock.setups.push(message.setup);
      send({ setupComplete: {} });
    } else if (message.type === 'session.update') {
      mock.setups.push(message.session);
      send({ type: 'session.updated' });
    } else if (message.realtimeInput?.audio) {
      hear(Buffer.from(message.realtimeInput.audio.data, 'base64'));
    } else if (message.type === 'input_audio_buffer.append') {
      hear(Buffer.from(message.audio, 'base64'));
    } else if (message.clientContent) {
      verbatim(message.clientContent.turns[0].parts[0].text);
    } else if (message.type === 'response.create' && message.response) {
      verbatim(message.response.instructions);
    } else if (message.toolResponse) {
      for (const { id, response } of message.toolResponse.functionResponses)
        waiting.get(id)?.(response);
    } else if (message.item?.type === 'function_call_output') {
      waiting.get(message.item.call_id)?.(JSON.parse(message.item.output));
    }
  });
}

// ---- 電話の会社 ----------------------------------------------------------------

/** かけてきた人の電話。届いた音声を実際の速さで流し、通知の合図を返す */
export class Phone {
  private queue: (Buffer | string)[] = [];
  private readonly timer: NodeJS.Timeout;
  private loudFrames = 0;
  readonly events: any[] = [];
  readonly closed: Promise<void>;
  isClosed = false;
  /** 流し終えた合図の数。AI の話が終わるたびに 1 つ増える */
  playedCount = 0;
  clearCount = 0;

  private constructor(
    private readonly socket: WebSocket,
    private readonly mock: MockModel,
  ) {
    socket.on('message', (data: RawData, isBinary) => {
      if (isBinary) return void this.queue.push(data as Buffer);
      const message = JSON.parse((data as Buffer).toString('utf8'));
      if (message.action === 'clear') {
        this.queue = [];
        this.clearCount += 1;
      } else if (message.action === 'notify')
        this.queue.push(JSON.stringify(message.payload));
      else this.events.push(message);
    });
    this.closed = new Promise((resolve) =>
      socket.on('close', () => {
        this.isClosed = true;
        clearInterval(this.timer);
        resolve();
      }),
    );
    socket.on('error', () => undefined);
    this.timer = setInterval(() => this.tick(), 20);
  }

  static async connect(
    url: string,
    ticket: string,
    mock: MockModel,
  ): Promise<Phone> {
    const socket = new WebSocket(url);
    const phone = new Phone(socket, mock);
    await new Promise((resolve, reject) => {
      socket.on('open', resolve);
      socket.on('error', reject);
    });
    socket.send(
      JSON.stringify({
        event: 'websocket:connected',
        'content-type': `audio/l16;rate=${RATE}`,
        ticket,
      }),
    );
    return phone;
  }

  /** 話す。話し終えて、AI が次に話し終えるまで待つ */
  async say(line: Line): Promise<void> {
    const before = this.playedCount;
    this.start(line);
    await this.until(() => this.playedCount > before, line.text);
  }

  /** 話し始める（AI が話している途中でも待たない） */
  start(line: Line): void {
    this.mock.lines.push(line);
    this.loudFrames = 8;
  }

  async until(isDone: () => boolean, what: string): Promise<void> {
    const untilMs = Date.now() + 15_000;
    while (!isDone()) {
      if (this.isClosed || Date.now() > untilMs)
        throw new Error(`待っても起きない（切断 ${this.isClosed}）: ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  /** いま AI の声が流れている */
  isHearing(): boolean {
    return this.queue.length > 5;
  }

  hangUp(): void {
    this.socket.close(1000);
  }

  private tick(): void {
    if (this.socket.readyState !== WebSocket.OPEN) return;
    this.socket.send(
      this.loudFrames > 0 ? tone(20, 12_000) : Buffer.alloc(FRAME_BYTES),
    );
    this.loudFrames = Math.max(0, this.loudFrames - 1);
    this.queue.shift();
    while (typeof this.queue[0] === 'string') {
      const payload = JSON.parse(this.queue.shift() as string);
      this.playedCount += 1;
      this.socket.send(JSON.stringify({ event: 'websocket:notify', payload }));
    }
  }
}

export const SIGNATURE_SECRET = 'mock-signature-secret-of-32-letters!';

/** 電話の会社が送る通知の署名 */
export function signedByVonage(
  body: object,
  options: { secret?: string; issuedAtMs?: number; signedBody?: object } = {},
): Record<string, string> {
  const encode = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString('base64url');
  const text = `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode({
    iss: 'Vonage',
    iat: Math.floor((options.issuedAtMs ?? Date.now()) / 1000),
    jti: randomUUID(),
    payload_hash: createHash('sha256')
      .update(JSON.stringify(options.signedBody ?? body))
      .digest('hex'),
  })}`;
  const signature = createHmac('sha256', options.secret ?? SIGNATURE_SECRET)
    .update(text)
    .digest('base64url');
  return { authorization: `Bearer ${text}.${signature}` };
}

/** 電話の会社の REST。通話の移し替えを受け取る */
export async function startMockVonage() {
  const redirected: { uuid: string; ncco: any[]; authorization: string }[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      redirected.push({
        uuid: request.url!.split('/').at(-1)!,
        ncco: body.destination.ncco,
        authorization: request.headers.authorization ?? '',
      });
      response.writeHead(204).end();
    });
  });
  const port = await listen(server);
  return {
    origin: `http://127.0.0.1:${port}`,
    redirected,
    close: () => closeServer(server),
  };
}

const listen = (server: Server, port = 0): Promise<number> =>
  new Promise((resolve) =>
    server.listen(port, '127.0.0.1', () =>
      resolve((server.address() as AddressInfo).port),
    ),
  );
const closeServer = (server: Server): Promise<void> =>
  new Promise((resolve) => server.close(() => resolve()));
