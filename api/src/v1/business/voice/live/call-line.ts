import type { WebSocket } from 'ws';
import { textAt, at, LIVE_AUDIO_RATE } from './protocol';

/** 電話の会社と決めた 1 フレームの長さ（20 ミリ秒） */
export const FRAME_BYTES = ((LIVE_AUDIO_RATE * 2) / 1000) * 20;
export const LINE_CONTENT_TYPE = `audio/l16;rate=${LIVE_AUDIO_RATE}`;

export type LineListener = {
  onAudio: (pcm: Buffer) => void;
  /** notify の印のところまで、相手に聞こえた */
  onPlayed: (mark: string) => void;
  onClose: () => void;
};

/**
 * #2194 客との 1 本の音声の接続。
 *
 * 【設計】形は電話の会社（Vonage）の WebSocket に合わせ、画面の «音声で試す» も同じ形で話す。
 * 本物の番号を契約する前でも、画面で試した会話がそのまま電話の受け口の試験になる。
 *
 * - 音声: 16bit モノラルの PCM。20 ミリ秒ずつ
 * - `{"action":"clear"}`: まだ流していない音声を捨てる
 * - `{"action":"notify","payload":{…}}`: ここまで流したら、同じ payload を返してもらう。
 *   «復唱を最後まで聞かせた» は、これが返ってきたときだけ真になる
 */
export class CallLine {
  private rest: Buffer = Buffer.alloc(0);

  constructor(
    private readonly socket: WebSocket,
    listener: LineListener,
  ) {
    socket.on('message', (data: Buffer, isBinary: boolean) => {
      if (isBinary) return listener.onAudio(data);
      const message = readLineMessage(data);
      const mark = textAt(message, 'payload', 'mark');
      if (at(message, 'event') === 'websocket:notify' && mark)
        listener.onPlayed(mark);
    });
    socket.on('close', () => listener.onClose());
    socket.on('error', () => socket.terminate());
  }

  play(pcm: Buffer): void {
    const audio = Buffer.concat([this.rest, pcm]);
    const end = audio.length - (audio.length % FRAME_BYTES);
    for (let start = 0; start < end; start += FRAME_BYTES)
      this.write(audio.subarray(start, start + FRAME_BYTES));
    this.rest = audio.subarray(end);
  }

  /** ここまで流し終えたら onPlayed で返る */
  mark(mark: string): void {
    if (this.rest.length > 0) {
      const last = Buffer.alloc(FRAME_BYTES);
      this.rest.copy(last);
      this.rest = Buffer.alloc(0);
      this.write(last);
    }
    this.write(JSON.stringify({ action: 'notify', payload: { mark } }));
  }

  clear(): void {
    this.rest = Buffer.alloc(0);
    this.write(JSON.stringify({ action: 'clear' }));
  }

  close(): void {
    this.socket.close(1000);
  }

  private write(data: Buffer | string): void {
    if (this.socket.readyState === this.socket.OPEN) this.socket.send(data);
  }
}

export function readLineMessage(data: Buffer): unknown {
  try {
    return JSON.parse(data.toString('utf8'));
  } catch {
    return null;
  }
}
