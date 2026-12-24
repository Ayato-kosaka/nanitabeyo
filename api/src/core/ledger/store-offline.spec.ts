import { isEveryDeviceSilent, isWatchedTime } from './store-offline';

const at = (time: string) => Date.parse(`2026-12-25T${time}:00+09:00`);
const period = (startMinute: number, endMinute: number, daysOfWeek = [5]) =>
  ({ startMinute, endMinute, daysOfWeek }) as never;
const day = (...periods: never[]) => ({
  serviceDate: '2026-12-25', // 金曜
  timeZone: 'Asia/Tokyo',
  periods,
});

describe('isWatchedTime', () => {
  const dinner = day(period(17 * 60, 23 * 60));
  it.each([
    ['15:59', false],
    ['16:00', true],
    ['22:59', true],
    ['23:00', false],
  ])('開店 1 時間前から閉店まで: %s', (time, expected) => {
    expect(isWatchedTime(dinner, at(time))).toBe(expected);
  });

  it('昼と夜の間は見張り続ける。24 時を越える営業も 1 日として見る', () => {
    const state = day(period(11 * 60, 14 * 60), period(17 * 60, 26 * 60));
    expect(isWatchedTime(state, at('15:00'))).toBe(true);
    expect(isWatchedTime(state, at('23:59') + 90 * 60_000)).toBe(true);
    expect(isWatchedTime(state, at('23:59') + 130 * 60_000)).toBe(false);
  });

  it('営業しない曜日・別の日の予約では見張らない', () => {
    const closed = day(period(17 * 60, 23 * 60, [1]));
    expect(isWatchedTime(closed, at('18:00'))).toBe(false);
    expect(isWatchedTime(dinner, at('18:00') - 86_400_000)).toBe(false);
  });
});

describe('isEveryDeviceSilent', () => {
  const now = at('18:00');
  it.each([
    ['端末が無い店は «切れている» とは言わない', null, false],
    ['4 分 59 秒', now - 299_000, false],
    ['5 分', now - 300_000, true],
    ['1 日来ていない端末は、しまってある', now - 86_400_000, false],
  ])('%s', (_name, lastSeenMs, expected) => {
    expect(isEveryDeviceSilent(lastSeenMs, now)).toBe(expected);
  });
});
