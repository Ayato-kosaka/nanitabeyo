import { createHash } from 'node:crypto';
import type { ValueSource } from '@shared/contracts/stores';
import { toServiceTime } from '@shared/domain/serviceDate';

/**
 * #2194 画面が読んだ中身の版の番号。送り返された番号が違えば、その間にほかの人が直している。
 * 行ごとの番号（lock_no）ではなく中身から作るので、何枚の表にまたがる画面でも 1 つで足りる。
 */
export const revisionOf = (value: unknown): string =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 32);

export const toDateColumn = (date: string) => new Date(`${date}T00:00:00Z`);
export const fromDateColumn = (date: Date) => date.toISOString().slice(0, 10);
/** Prisma は TIME を 1970-01-01 の UTC の Date でやり取りする */
export const toTimeColumn = (time: string) =>
  new Date(`1970-01-01T${time}:00Z`);

/** 店の暦の «今日»。深夜営業の営業日ではなく、店ページに出す日付に使う */
export const calendarToday = (timeZone: string, now = new Date()): string =>
  toServiceTime(now, timeZone, 24).serviceDate;

/** 取り込みの出どころの細かい名前は、店の人には意味が無いので «取り込み» にまとめる */
export function toValueSource(source: string | null | undefined): ValueSource {
  if (!source) return 'none';
  if (source === 'owner' || source === 'official_site' || source === 'user') {
    return source;
  }
  return 'import';
}

/** 店が打った電話番号 → E.164。読めなければ null */
export function toE164(input: string): string | null {
  const text = input.normalize('NFKC').replace(/[^\d+]/g, '');
  if (/^\+[1-9]\d{7,14}$/.test(text)) return text;
  return /^0\d{9,10}$/.test(text) ? `+81${text.slice(1)}` : null;
}
