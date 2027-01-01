import { Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import type { PrismaClient } from '../../../../shared/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { findBlockedUserIds } from './user-blocks';

/** #2402 見る人とブロックの関係にある利用者。1 回の要求の中では、何か所で使っても 1 回だけ読む */
@Injectable()
export class UserBlocks {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cls: ClsService,
  ) {}

  /** ログインしていない人（userId なし）は、問い合わせずに空を返す。トランザクションの中では、その接続を db に渡す */
  of(
    userId: string | null | undefined,
    db: Pick<PrismaClient, '$queryRaw'> = this.prisma.prisma,
  ): Promise<readonly string[]> {
    if (!userId) return Promise.resolve([]);
    if (!this.cls.isActive()) return findBlockedUserIds(db, userId);
    const key = `userBlocks:${userId}`;
    const known = this.cls.get<Promise<readonly string[]> | undefined>(key);
    if (known) return known;
    const reading = findBlockedUserIds(db, userId);
    this.cls.set(key, reading);
    // 失敗した結果は残さない
    reading.catch(() => this.cls.set(key, undefined));
    return reading;
  }
}
