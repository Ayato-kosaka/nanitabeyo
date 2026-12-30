import { mp4Of } from '../../../../test/integration/support/video';
import { readVideoDurationMs } from './menu-video-file';

/** 読んだ範囲を記録しながら、ファイルの一部を返す */
function fileOf(body: Buffer) {
  const ranges: [number, number][] = [];
  const read = async (start: number, length: number) => {
    ranges.push([start, length]);
    return body.subarray(start, start + length);
  };
  return { ranges, duration: () => readVideoDurationMs(read, body.length) };
}

describe('readVideoDurationMs', () => {
  it('映像を含む mp4 の長さを返し、映像のデータは読まない', async () => {
    const file = fileOf(mp4Of(95));
    expect(await file.duration()).toBe(95_000);
    // ftyp は 20 バイト、mdat は 72 バイト。mdat は先頭だけを読み、moov へ進む
    expect(file.ranges.slice(0, 3)).toEqual([
      [0, 16],
      [20, 16],
      [92, 16],
    ]);
  });

  it('全体の長さだけを短く書いたファイルは、映像の長さで判定する', async () => {
    const body = mp4Of(300);
    // mvhd の長さ（種類の 4 バイトの後、版などの 16 バイトの次）
    body.writeUInt32BE(1000, body.indexOf('mvhd') + 4 + 16);
    expect(await fileOf(body).duration()).toBe(300_000);
  });

  it.each([
    ['音声だけのファイル', mp4Of(10, 'soun')],
    ['長さが 0 のファイル', mp4Of(0)],
    ['途中で切れたファイル', mp4Of(10).subarray(0, 120)],
    ['動画ではないファイル', Buffer.from('これは動画ではありません')],
    ['空のファイル', Buffer.alloc(0)],
  ])('%s は null を返す', async (_name, body) => {
    expect(await fileOf(body).duration()).toBeNull();
  });
});
