/**
 * #2194 音声モデル（リアルタイム音声の API）との約束。
 *
 * 【設計】
 * - 会社ごとの違いは、この形に直すところで終わらせる。会話の進行（live-call.ts）は、
 *   どの会社のモデルとつながっているかを知らない。予備へ切り替えても、予約の規則は 1 行も変わらない。
 * - ここは文字列を組み立てて読むだけで、通信はしない（通信は model-connection.ts）。
 */
import { LINE_RATE } from '@shared/contracts/voice';
import type { VoiceToolDefinition } from '@shared/domain/voice';

export const LIVE_PROVIDERS = ['gemini', 'openai'] as const;
export type LiveProviderId = (typeof LIVE_PROVIDERS)[number];

/** 行きも帰りも 16bit・モノラル・リトルエンディアンの PCM。両社と電話回線の全部が受けるのがこの速さ */
export const LIVE_AUDIO_RATE = LINE_RATE;
const BYTES_PER_MS = (LIVE_AUDIO_RATE * 2) / 1000;
/** base64 の音声の長さ（ミリ秒） */
export const audioMsOf = (base64: string): number => {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return ((base64.length * 3) / 4 - padding) / BYTES_PER_MS;
};

/** 費用の数え方。`voice.provider_rates.meter` と同じ語 */
export const LIVE_METERS = [
  'audio_input',
  'audio_output',
  'text_input',
  'text_output',
  'cached_input',
] as const;
export type LiveMeter = (typeof LIVE_METERS)[number];
/** 使ったトークンの数 */
export type LiveUsage = Partial<Record<LiveMeter, number>>;

export type LiveSetup = {
  model: string;
  instructions: string;
  tools: readonly VoiceToolDefinition[];
  voiceName: string;
};
export type LiveToolCall = { id: string; name: string; args: unknown };
export type LiveToolReply = {
  id: string;
  name: string;
  response: Record<string, unknown>;
};

/** 音声モデルから届いたこと */
export type LiveEvent =
  | { type: 'ready' }
  /** itemId は、さえぎられたときに «どこまで聞かせたか» を伝える相手 */
  | { type: 'audio'; base64: string; itemId: string | null }
  /** AI が話した言葉の文字起こし。届いた順につなぐ */
  | { type: 'ai_text'; text: string }
  /** AI がひと続きを話し終えた（再生はまだ続いている） */
  | { type: 'ai_done' }
  /** 客が話し始めた。文字はこの後に届く */
  | { type: 'caller_speaking' }
  /** 客の言葉の文字起こし。isFinal が false なら続きがある */
  | { type: 'caller_text'; text: string; isFinal: boolean }
  /** 客が AI の話をさえぎった */
  | { type: 'interrupted' }
  | { type: 'tool_calls'; calls: readonly LiveToolCall[] }
  | { type: 'usage'; usage: LiveUsage }
  /** まもなく相手から切られる */
  | { type: 'closing' }
  | { type: 'error'; code: string };

export type LiveProtocol = {
  readonly id: LiveProviderId;
  /** 客の文字起こしが «全部そろった» と分かるか。分からなければ、確定の前に少し待つ */
  readonly marksFinalText: boolean;
  /** つないだら最初に送るもの */
  setup: (setup: LiveSetup) => object;
  audio: (base64: string) => object;
  /** AI に、この文をそのまま話させる */
  say: (text: string) => readonly object[];
  toolReplies: (replies: readonly LiveToolReply[]) => readonly object[];
  /** 途中で止めた話の、聞かせたところまでを伝える */
  cut: (itemId: string, playedMs: number) => readonly object[];
  parse: (message: unknown) => readonly LiveEvent[];
};

export type Json = Readonly<Record<string, unknown>>;
/** 相手から届いた JSON の中を、型を決めつけずにたどる */
export const at = (
  value: unknown,
  ...path: readonly (string | number)[]
): unknown =>
  path.reduce<unknown>(
    (now, key) =>
      typeof now === 'object' && now !== null
        ? (now as Record<string | number, unknown>)[key]
        : undefined,
    value,
  );
export const textAt = (
  value: unknown,
  ...path: readonly (string | number)[]
): string | null => {
  const found = at(value, ...path);
  return typeof found === 'string' && found !== '' ? found : null;
};
export const listAt = (
  value: unknown,
  ...path: readonly (string | number)[]
): readonly unknown[] => {
  const found = at(value, ...path);
  return Array.isArray(found) ? found : [];
};
export const countAt = (
  value: unknown,
  ...path: readonly (string | number)[]
): number => {
  const found = at(value, ...path);
  return typeof found === 'number' && found > 0 ? found : 0;
};

/** 一字も変えずに読ませる頼み方。あいさつ・無言の声かけ・打ち切りの文に使う */
export const verbatim = (text: string): string =>
  `次の「」の中の文だけを、一字も変えずに日本語で読み上げてください。ほかのことは話さないでください。「${text}」`;
