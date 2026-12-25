import { chooseTranscriber } from './memo-transcriber';

const choose = (
  API_NODE_ENV: string,
  BOOKING_MEMO_TRANSCRIBER: 'off' | 'sample',
) => chooseTranscriber({ API_NODE_ENV, BOOKING_MEMO_TRANSCRIBER });

describe('録音を変換する相手の選び方', () => {
  it('設定が無ければ無効にする', async () => {
    const transcriber = choose('development', 'off');
    expect(transcriber.kind).toBe('off');
    await expect(
      transcriber.transcribe(Buffer.alloc(1), 'audio/webm'),
    ).rejects.toMatchObject({ code: 'NOT_CONFIGURED' });
  });
  it('本番では、見本に設定しても無効にする', () => {
    expect(choose('production', 'sample').kind).toBe('off');
  });
  it('見本は、短すぎる録音を «聞き取れない» と返す', async () => {
    const transcriber = choose('development', 'sample');
    const text = (bytes: number) =>
      transcriber.transcribe(Buffer.alloc(bytes), 'audio/webm');
    expect(await text(100)).toBe('');
    expect(await text(20_000)).toContain('鈴木様');
  });
});
