import { oneAtATime, portraitCrop } from './image-intake';

describe('oneAtATime', () => {
  it('同時に頼まれても 1 件ずつ、頼まれた順に行う。途中で失敗しても次へ進む', async () => {
    const log: string[] = [];
    let running = 0;
    const work = (name: string, fails = false) =>
      oneAtATime(async () => {
        running += 1;
        expect(running).toBe(1);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running -= 1;
        log.push(name);
        if (fails) throw new Error(name);
        return name;
      });
    const results = await Promise.allSettled([
      work('a'),
      work('b', true),
      work('c'),
    ]);
    expect(log).toEqual(['a', 'b', 'c']);
    expect(results.map((result) => result.status)).toEqual([
      'fulfilled',
      'rejected',
      'fulfilled',
    ]);
  });
});

describe('portraitCrop', () => {
  const center = { x: 50, y: 50 };
  it('横長は左右を、9:16 より縦長は上下を切り落として、9:16 にする', () => {
    expect(portraitCrop({ width: 1600, height: 1600 }, center)).toEqual({
      left: 350,
      top: 0,
      width: 900,
      height: 1600,
    });
    expect(portraitCrop({ width: 900, height: 2000 }, center)).toEqual({
      left: 0,
      top: 200,
      width: 900,
      height: 1600,
    });
  });
  it('表示範囲の位置に合わせて動き、写真の外へは出ない', () => {
    const size = { width: 1600, height: 1600 };
    expect(portraitCrop(size, { x: 0, y: 50 }).left).toBe(0);
    expect(portraitCrop(size, { x: 100, y: 50 }).left).toBe(1600 - 900);
  });
  it('9:16 の写真は切り落とさない', () => {
    const size = { width: 1080, height: 1920 };
    expect(portraitCrop(size, { x: 0, y: 100 })).toEqual({
      left: 0,
      top: 0,
      ...size,
    });
  });
});
