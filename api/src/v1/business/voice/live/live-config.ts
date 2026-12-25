import { Injectable } from '@nestjs/common';
import { env } from '../../../../core/config/env';
import { gemini } from './gemini';
import type { LiveLimits } from './limits';
import type { LiveTiming } from './live-call';
import { openai } from './openai';
import type { LiveProtocol } from './protocol';

/** つなぎ先 1 つ。先頭から順に試す */
export type LiveProvider = {
  protocol: LiveProtocol;
  model: string;
  voiceName: string;
  url: string;
  headers: Readonly<Record<string, string>>;
};

const GEMINI_PATH =
  '/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

/**
 * #2194 音声モデルのつなぎ先と、使ってよい量。
 *
 * 【設計】鍵はサーバーの環境変数にだけ置く。画面には、鍵もつなぎ先も渡さない（音声は必ずこの API を通る）。
 * 鍵が 1 つも無い環境では providers が空になり、画面は «文字の会話» だけを出す。
 */
@Injectable()
export class LiveConfig {
  /** 手元の代役につないでいる。画面に «お試し» と出す */
  readonly isMock =
    env.API_NODE_ENV !== 'production' && env.VOICE_LIVE_ORIGIN !== undefined;
  providers: readonly LiveProvider[] = providersFrom(
    this.isMock ? env.VOICE_LIVE_ORIGIN : undefined,
  );
  /** この API の、外から見える宛先（`wss://…`） */
  readonly lineOrigin = env.CLOUD_RUN_URL.startsWith('http://localhost')
    ? `ws://localhost:${process.env.PORT ?? 3000}`
    : env.CLOUD_RUN_URL.replace(/^http/, 'ws');
  /** 待ち時間。試験だけが短くする */
  timing: Partial<LiveTiming> = {};
  limits: LiveLimits = {
    callsPerDay: env.VOICE_LIVE_CALLS_PER_DAY,
    callMinutes: env.VOICE_LIVE_CALL_MINUTES,
    minutesPerMonth: env.VOICE_LIVE_MINUTES_PER_MONTH,
    costPerMonth: env.VOICE_LIVE_COST_PER_MONTH ?? null,
  };
}

/** @param mockOrigin 代役の宛先（`ws://…`）。あれば、鍵が無くても両社の代役へつなぐ */
export function providersFrom(mockOrigin?: string): LiveProvider[] {
  const { GEMINI_API_KEY, OPENAI_API_KEY } = env;
  const providers: LiveProvider[] = [];
  if (GEMINI_API_KEY || mockOrigin) {
    providers.push({
      protocol: gemini,
      model: env.VOICE_GEMINI_MODEL,
      voiceName: env.VOICE_GEMINI_VOICE,
      url: `${mockOrigin ?? 'wss://generativelanguage.googleapis.com'}${GEMINI_PATH}`,
      headers: { 'x-goog-api-key': mockOrigin ? 'mock' : GEMINI_API_KEY! },
    });
  }
  if (OPENAI_API_KEY || mockOrigin) {
    providers.push({
      protocol: openai,
      model: env.VOICE_OPENAI_MODEL,
      voiceName: env.VOICE_OPENAI_VOICE,
      url: `${mockOrigin ?? 'wss://api.openai.com'}/v1/realtime?model=${encodeURIComponent(env.VOICE_OPENAI_MODEL)}`,
      headers: {
        Authorization: `Bearer ${mockOrigin ? 'mock' : OPENAI_API_KEY!}`,
      },
    });
  }
  return providers;
}
