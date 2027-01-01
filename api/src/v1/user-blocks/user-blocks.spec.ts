import { Prisma } from '../../../../shared/prisma/client';
import {
  exceptPostsBy,
  wherePostsExcept,
  whereReviewsExcept,
} from './user-blocks';
import { UserBlocks } from './user-blocks.service';

const [ME, OTHER, THIRD] = ['1', '2', '3'].map(
  (n) =>
    `${n.repeat(8)}-${n.repeat(4)}-4${n.repeat(3)}-8${n.repeat(3)}-${n.repeat(12)}`,
);

describe('#2402 ブロックの関係にある人の分を除く条件', () => {
  it('除く相手が居なければ空になり、既存の問い合わせを変えない', () => {
    expect(exceptPostsBy([])).toBe(Prisma.empty);
    expect(wherePostsExcept([])).toEqual({});
    expect(whereReviewsExcept([])).toEqual({});
  });

  it('投稿者の居ない投稿と、店舗の写真・動画は除かない', () => {
    const { sql, values } = exceptPostsBy([OTHER]);
    expect(sql.replace(/\s+/g, ' ').trim()).toBe(
      'AND (dm.owner_store_id IS NOT NULL OR dm.user_id IS NULL OR dm.user_id <> ALL(?::uuid[]))',
    );
    expect(values).toEqual([[OTHER]]);
  });

  it('Prisma の条件は、既にある OR を上書きしない', () => {
    for (const where of [
      wherePostsExcept([OTHER]),
      whereReviewsExcept([OTHER]),
    ])
      expect(Object.keys(where)).toEqual(['AND']);
  });
});

describe('#2402 UserBlocks', () => {
  /** 1 回の要求（nestjs-cls）の代わり。`isActive` が false のときは、要求の外 */
  const setUp = (isActive = true) => {
    const kept = new Map<string, unknown>();
    const $queryRaw = jest
      .fn()
      .mockResolvedValue([ME, OTHER, 'Q1', THIRD].map((id) => ({ id })));
    const blocks = new UserBlocks(
      { prisma: { $queryRaw } } as never,
      {
        isActive: () => isActive,
        get: (key: string) => kept.get(key),
        set: (key: string, value: unknown) => kept.set(key, value),
      } as never,
    );
    return { blocks, $queryRaw };
  };

  it('本人と、利用者の ID の形でない値を除いて返す', async () => {
    expect(await setUp().blocks.of(ME)).toEqual([OTHER, THIRD]);
  });

  it('1 回の要求の中では、1 人につき 1 回だけ読む', async () => {
    const { blocks, $queryRaw } = setUp();
    await Promise.all([blocks.of(ME), blocks.of(ME)]);
    await blocks.of(ME);
    expect($queryRaw).toHaveBeenCalledTimes(1);
    await blocks.of(OTHER);
    expect($queryRaw).toHaveBeenCalledTimes(2);
  });

  it('要求の外では、毎回読む。ログインしていない人では読まない', async () => {
    const { blocks, $queryRaw } = setUp(false);
    expect(await blocks.of(undefined)).toEqual([]);
    expect($queryRaw).not.toHaveBeenCalled();
    await blocks.of(ME);
    await blocks.of(ME);
    expect($queryRaw).toHaveBeenCalledTimes(2);
  });

  it('失敗した結果を残さない', async () => {
    const { blocks, $queryRaw } = setUp();
    $queryRaw.mockRejectedValueOnce(new Error('切断'));
    await expect(blocks.of(ME)).rejects.toThrow('切断');
    expect(await blocks.of(ME)).toEqual([OTHER, THIRD]);
  });

  it('トランザクションの接続を渡すと、その接続で読む', async () => {
    const { blocks, $queryRaw } = setUp();
    const tx = { $queryRaw: jest.fn().mockResolvedValue([{ id: OTHER }]) };
    expect(await blocks.of(ME, tx as never)).toEqual([OTHER]);
    expect($queryRaw).not.toHaveBeenCalled();
  });
});
