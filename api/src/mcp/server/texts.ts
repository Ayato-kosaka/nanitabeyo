import type { ReservationStatus } from '@shared/domain/reservationStatus';
import {
  addDays,
  dayOfWeek,
  formatMinute,
  toServiceTime,
} from '@shared/domain/serviceDate';
import { cutText } from '@shared/domain/storableText';

/** #2281 AI サービスへ返す文。店舗・お客様の画面と同じ用語と書式を使う */

const WEEKDAYS = '日月火水木金土';
/** 12月25日（金） */
export function dateText(date: string): string {
  const [, month, day] = date.split('-').map(Number);
  return `${month}月${day}日（${WEEKDAYS[dayOfWeek(date)]}）`;
}

export type Clock = { timeZone: string; dayEndHour: number };
export const serviceTimeOf = (ms: number, clock: Clock) =>
  toServiceTime(new Date(ms), clock.timeZone, clock.dayEndHour);
export const timeText = (ms: number, clock: Clock) =>
  formatMinute(serviceTimeOf(ms, clock).minute);
export const todayOf = (clock: Clock) =>
  serviceTimeOf(Date.now(), clock).serviceDate;
/** 12月25日（金）19:00 */
export function momentText(ms: number, clock: Clock): string {
  const { serviceDate, minute } = serviceTimeOf(ms, clock);
  return `${dateText(serviceDate)}${formatMinute(minute)}`;
}
/** 12月25日（金）19:00〜21:00 */
export function periodText(startMs: number, endMs: number, clock: Clock) {
  const { serviceDate, minute } = serviceTimeOf(startMs, clock);
  const end = minute + Math.round((endMs - startMs) / 60_000);
  return `${dateText(serviceDate)}${formatMinute(minute)}〜${formatMinute(end)}`;
}

/** `19:00`・`25:30` → 0 時からの分。形は入力の検査が保証する */
export function minuteOf(time: string): number {
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

export const moneyText = (minor: number, currency: string) =>
  new Intl.NumberFormat('ja-JP', { style: 'currency', currency }).format(
    minor /
      10 **
        (new Intl.NumberFormat('ja-JP', {
          style: 'currency',
          currency,
        }).resolvedOptions().maximumFractionDigits ?? 0),
  );

export const STATUS_TEXT: Readonly<Record<ReservationStatus, string>> = {
  hold: '仮押さえ中',
  requested: '承認待ち',
  confirmed: '来店前',
  seated: '着席中',
  paid: '会計済み',
  left: '退店済み',
  cancelled: 'キャンセル',
  no_show: '無断キャンセル',
  deleted: '削除済み',
};

/**
 * お客様や店舗が入力した文章。AI サービスへの指示として読まれないように、
 * 見えない文字を除き、1 行にして、長さを制限する。
 */
export function externalText(
  value: string | null | undefined,
  max = 300,
): string | null {
  const text = (value ?? '')
    // 制御文字・書字方向の指定・幅の無い文字・タグ文字。人の目に見えない指示を運べる
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text === '') return null;
  return text.length > max ? `${cutText(text, max)}…` : text;
}

/** 表の 1 マス。入力された文章で、表の形・リンク・画像を作れないようにする */
const cell = (value: string) =>
  value.replace(/[\\`*_[\]()<>|!#~]/g, (char) => `\\${char}`);
export function table(
  header: readonly string[],
  rows: readonly (readonly string[])[],
): string {
  const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`;
  return [
    line(header),
    line(header.map(() => '---')),
    ...rows.map((row) => line(row.map(cell))),
  ].join('\n');
}

/** 期間が長すぎる問い合わせを断るための、日数 */
export function daysBetween(from: string, to: string, max: number): number {
  let days = 0;
  while (days <= max && addDays(from, days) < to) days++;
  return days;
}
