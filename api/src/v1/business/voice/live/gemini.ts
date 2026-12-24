import {
  at,
  countAt,
  LIVE_AUDIO_RATE,
  listAt,
  type Json,
  type LiveEvent,
  type LiveMeter,
  type LiveProtocol,
  type LiveUsage,
  textAt,
  verbatim,
} from './protocol';

/**
 * #2194 Gemini の Live API（BidiGenerateContent）。
 *
 * 【設計】台帳の処理は全部 BLOCKING にする。既定（NON_BLOCKING）では、結果が返る前に «お取りしました» と
 * 話し始められる。考える時間（thinking）を足すと BLOCKING が使えなくなるので、足さない。
 */
export const gemini: LiveProtocol = {
  id: 'gemini',
  marksFinalText: false,
  setup: ({ model, instructions, tools, voiceName }) => ({
    setup: {
      model: `models/${model}`,
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: { prebuiltVoiceConfig: { voiceName } },
          languageCode: 'ja-JP',
        },
      },
      systemInstruction: { parts: [{ text: instructions }] },
      tools: [
        {
          functionDeclarations: tools.map(
            ({ name, description, parameters }) => ({
              name,
              description,
              parametersJsonSchema: parameters,
              behavior: 'BLOCKING',
            }),
          ),
        },
      ],
      realtimeInputConfig: { activityHandling: 'START_OF_ACTIVITY_INTERRUPTS' },
      inputAudioTranscription: { languageCodes: ['ja-JP'] },
      outputAudioTranscription: {},
    },
  }),
  audio: (data) => ({
    realtimeInput: {
      audio: { mimeType: `audio/pcm;rate=${LIVE_AUDIO_RATE}`, data },
    },
  }),
  say: (text) => [
    {
      clientContent: {
        turns: [{ role: 'user', parts: [{ text: verbatim(text) }] }],
        turnComplete: true,
      },
    },
  ],
  toolReplies: (replies) => [{ toolResponse: { functionResponses: replies } }],
  // どこまで聞かせたかは、相手が自分で数えている
  cut: () => [],
  parse: (message) => {
    const events: LiveEvent[] = [];
    if (at(message, 'setupComplete') !== undefined)
      events.push({ type: 'ready' });
    const content = at(message, 'serverContent');
    const heard = textAt(content, 'inputTranscription', 'text');
    if (heard)
      events.push({ type: 'caller_text', text: heard, isFinal: false });
    if (at(content, 'interrupted') === true)
      events.push({ type: 'interrupted' });
    const said = textAt(content, 'outputTranscription', 'text');
    if (said) events.push({ type: 'ai_text', text: said });
    for (const part of listAt(content, 'modelTurn', 'parts')) {
      const base64 = textAt(part, 'inlineData', 'data');
      if (base64) events.push({ type: 'audio', base64, itemId: null });
    }
    const calls = listAt(message, 'toolCall', 'functionCalls').flatMap(
      (call) => {
        const [id, name] = [textAt(call, 'id'), textAt(call, 'name')];
        return id && name ? [{ id, name, args: at(call, 'args') ?? {} }] : [];
      },
    );
    if (calls.length > 0) events.push({ type: 'tool_calls', calls });
    if (at(content, 'turnComplete') === true) events.push({ type: 'ai_done' });
    const usage = usageOf(at(message, 'usageMetadata'));
    if (usage) events.push({ type: 'usage', usage });
    if (at(message, 'goAway') !== undefined) events.push({ type: 'closing' });
    return events;
  },
};

function usageOf(meta: unknown): LiveUsage | null {
  if (typeof meta !== 'object' || meta === null) return null;
  const usage: LiveUsage = {};
  const add = (meter: LiveMeter, count: number) => {
    if (count !== 0) usage[meter] = Math.max(0, (usage[meter] ?? 0) + count);
  };
  const byKind = (key: string, audio: LiveMeter, text: LiveMeter, sign = 1) => {
    for (const detail of listAt(meta, key)) {
      add(
        textAt(detail as Json, 'modality') === 'AUDIO' ? audio : text,
        sign * countAt(detail, 'tokenCount'),
      );
    }
  };
  byKind('promptTokensDetails', 'audio_input', 'text_input');
  // 入力の数には、単価の違うキャッシュの分も入っている
  byKind('cacheTokensDetails', 'audio_input', 'text_input', -1);
  byKind('toolUsePromptTokensDetails', 'audio_input', 'text_input');
  byKind('responseTokensDetails', 'audio_output', 'text_output');
  add('text_output', countAt(meta, 'thoughtsTokenCount'));
  add('cached_input', countAt(meta, 'cachedContentTokenCount'));
  return Object.keys(usage).length > 0 ? usage : null;
}
