import {
  at,
  countAt,
  LIVE_AUDIO_RATE,
  listAt,
  type LiveEvent,
  type LiveMeter,
  type LiveProtocol,
  type LiveToolCall,
  type LiveUsage,
  textAt,
  verbatim,
} from './protocol';

const FORMAT = { type: 'audio/pcm', rate: LIVE_AUDIO_RATE };
/** 客の言葉の文字起こし。復唱への «はい» は、これだけを見て決める */
const TRANSCRIBER = 'gpt-live-transcribe';

/** #2194 OpenAI の Realtime API。予備として、Gemini と同じ約束に合わせる */
export const openai: LiveProtocol = {
  id: 'openai',
  marksFinalText: true,
  setup: (setup) => ({ type: 'session.update', session: openaiSession(setup) }),
  audio: (audio) => ({ type: 'input_audio_buffer.append', audio }),
  say: (text) => [
    {
      type: 'response.create',
      response: { instructions: verbatim(text), tool_choice: 'none' },
    },
  ],
  toolReplies: (replies) => [
    ...replies.map(({ id, response }) => ({
      type: 'conversation.item.create',
      item: {
        type: 'function_call_output',
        call_id: id,
        output: JSON.stringify(response),
      },
    })),
    { type: 'response.create' },
  ],
  cut: (itemId, playedMs) => [
    {
      type: 'conversation.item.truncate',
      item_id: itemId,
      content_index: 0,
      audio_end_ms: Math.floor(playedMs),
    },
  ],
  parse: (message) => {
    switch (textAt(message, 'type')) {
      case 'session.updated':
        return [{ type: 'ready' }];
      case 'response.output_audio.delta': {
        const base64 = textAt(message, 'delta');
        return base64
          ? [{ type: 'audio', base64, itemId: textAt(message, 'item_id') }]
          : [];
      }
      case 'response.output_audio_transcript.delta': {
        const text = textAt(message, 'delta');
        return text ? [{ type: 'ai_text', text }] : [];
      }
      case 'input_audio_buffer.speech_started':
        return [{ type: 'caller_speaking' }, { type: 'interrupted' }];
      case 'conversation.item.input_audio_transcription.completed':
        return [
          {
            type: 'caller_text',
            text: textAt(message, 'transcript') ?? '',
            isFinal: true,
          },
        ];
      case 'conversation.item.input_audio_transcription.failed':
        return [{ type: 'caller_text', text: '', isFinal: true }];
      case 'response.done':
        return doneOf(at(message, 'response'));
      case 'error':
        return [
          {
            type: 'error',
            code: textAt(message, 'error', 'code') ?? 'unknown',
          },
        ];
      default:
        return [];
    }
  },
};

export const openaiSession = ({
  model,
  instructions,
  tools,
  voiceName,
}: Parameters<LiveProtocol['setup']>[0]) => ({
  type: 'realtime',
  model,
  output_modalities: ['audio'],
  instructions,
  audio: {
    input: {
      format: FORMAT,
      transcription: { model: TRANSCRIBER, languages: ['ja'] },
      turn_detection: {
        type: 'semantic_vad',
        create_response: true,
        interrupt_response: true,
      },
    },
    output: { format: FORMAT, voice: voiceName },
  },
  tools: tools.map(({ name, description, parameters }) => ({
    type: 'function',
    name,
    description,
    parameters,
  })),
  tool_choice: 'auto',
});

/** 関数の呼び出しは、ひと続きが終わったところでまとめて読む。途中で返すと、次の返事を始められない */
function doneOf(response: unknown): LiveEvent[] {
  const calls = listAt(response, 'output').flatMap((item): LiveToolCall[] => {
    if (textAt(item, 'type') !== 'function_call') return [];
    const [id, name] = [textAt(item, 'call_id'), textAt(item, 'name')];
    return id && name
      ? [{ id, name, args: parsed(textAt(item, 'arguments')) }]
      : [];
  });
  const events: LiveEvent[] = [{ type: 'ai_done' }];
  const usage = usageOf(at(response, 'usage'));
  if (usage) events.push({ type: 'usage', usage });
  // さえぎられて取り消された返事の中の呼び出しは、客が言い直す前のもの
  if (calls.length > 0 && textAt(response, 'status') !== 'cancelled')
    events.push({ type: 'tool_calls', calls });
  return events;
}

function parsed(text: string | null): unknown {
  try {
    return JSON.parse(text ?? '{}');
  } catch {
    // 引数の検査（runVoiceTool）で必ず断られる値にする
    return null;
  }
}

function usageOf(usage: unknown): LiveUsage | null {
  const cachedAudio = countAt(
    usage,
    'input_token_details',
    'cached_tokens_details',
    'audio_tokens',
  );
  const cached = countAt(usage, 'input_token_details', 'cached_tokens');
  const counts: Record<LiveMeter, number> = {
    audio_input:
      countAt(usage, 'input_token_details', 'audio_tokens') - cachedAudio,
    text_input:
      countAt(usage, 'input_token_details', 'text_tokens') -
      (cached - cachedAudio),
    cached_input: cached,
    audio_output: countAt(usage, 'output_token_details', 'audio_tokens'),
    text_output: countAt(usage, 'output_token_details', 'text_tokens'),
  };
  const used = Object.entries(counts).filter(([, count]) => count > 0);
  return used.length > 0 ? Object.fromEntries(used) : null;
}
