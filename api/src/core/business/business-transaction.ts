import { Injectable } from '@nestjs/common';
import type { Prisma, PrismaClient } from '../../../../shared/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { readDbError } from './db-error';

export type Tx = Prisma.TransactionClient;

/** 直列化の失敗・行き詰まり。相手が終わったあとにやり直せば通る */
const RETRYABLE = new Set(['40001', '40P01']);

/**
 * #2194 店向けの DB の入口。読むだけなら `db`、書くなら `run`。
 *
 * 【設計】既存の既定（60 秒待つ）は、混んだ店で «押しても 1 分固まる» になる。
 * 店の操作は 5 秒で諦めて、画面にやり直させる。
 *
 * ⚠️ `run` の中で外部（決済・メール・提携サイト）を呼ばない。相手が遅いと、店の行を握ったまま
 * 全部の操作が止まる。送るものは `booking.outbox` に積む。
 */
@Injectable()
export class BusinessTransaction {
  constructor(private readonly prismaService: PrismaService) {}

  /** 読むだけの問い合わせ */
  get db(): PrismaClient {
    return this.prismaService.prisma;
  }

  async run<T>(
    work: (tx: Tx) => Promise<T>,
    options: {
      timeoutMs?: number;
      /** 何本かの読み取りを «同じ瞬間の姿» に揃えたいときだけ RepeatableRead */
      isolationLevel?: Prisma.TransactionIsolationLevel;
    } = {},
  ): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.prismaService.withTransaction(work, {
          maxWait: 5_000,
          timeout: options.timeoutMs ?? 5_000,
          isolationLevel: options.isolationLevel,
          isPrivate: true,
        });
      } catch (error) {
        const state = readDbError(error)?.sqlState;
        if (attempt >= 2 || !state || !RETRYABLE.has(state)) throw error;
        await new Promise((resolve) =>
          setTimeout(resolve, 20 * 2 ** attempt + Math.random() * 30),
        );
      }
    }
  }
}
