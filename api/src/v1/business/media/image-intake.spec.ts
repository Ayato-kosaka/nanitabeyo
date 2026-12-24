import { oneAtATime } from './image-intake';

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
