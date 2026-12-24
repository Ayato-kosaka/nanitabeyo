import {
  isEveryDeviceSilent,
  isGuarded,
  isWatchedTime,
  nextWatchStep,
} from './store-offline';

const MINUTE = 60_000;
const at = (time: string) => Date.parse(`2026-12-25T${time}:00+09:00`);
const period = (startMinute: number, endMinute: number, daysOfWeek = [5]) =>
  ({
    startMinute,
    endMinute,
    lastEntryMinute: endMinute - 60,
    daysOfWeek,
  }) as never;
type Day = Parameters<typeof isWatchedTime>[0];
const day = (periods: never[], extra: Partial<Day> = {}): Day => ({
  serviceDate: '2026-12-25', // 金曜
  timeZone: 'Asia/Tokyo',
  periods,
  overrides: [],
  isHoliday: false,
  settings: { holidayRule: 'as_weekday' } as Day['settings'],
  ...extra,
});

describe('isWatchedTime', () => {
  const dinner = day([period(17 * 60, 23 * 60)]);
  it.each([
    ['15:59', false],
    ['16:00', true],
    ['22:59', true],
    ['23:00', false],
  ])('開店 1 時間前から閉店まで: %s', (time, expected) => {
    expect(isWatchedTime(dinner, at(time))).toBe(expected);
  });

  it('昼と夜の間は見張り続ける。24 時を越える営業も 1 日として見る', () => {
    const state = day([period(11 * 60, 14 * 60), period(17 * 60, 26 * 60)]);
    expect(isWatchedTime(state, at('15:00'))).toBe(true);
    expect(isWatchedTime(state, at('23:59') + 90 * MINUTE)).toBe(true);
    expect(isWatchedTime(state, at('23:59') + 130 * MINUTE)).toBe(false);
  });

  it('営業しない曜日・別の日の予約では見張らない', () => {
    const closed = day([period(17 * 60, 23 * 60, [1])]);
    expect(isWatchedTime(closed, at('18:00'))).toBe(false);
    expect(isWatchedTime(dinner, at('18:00') - 86_400_000)).toBe(false);
  });

  it('臨時休業・祝日の休みは見張らず、特別営業はその時間で見張る', () => {
    const periods = [period(17 * 60, 23 * 60)];
    const override = (kind: string, startMinute: number | null) =>
      [
        {
          kind,
          startMinute,
          endMinute: startMinute === null ? null : startMinute + 180,
        },
      ] as unknown as Day['overrides'];
    const closed = day(periods, { overrides: override('closed', null) });
    expect(isWatchedTime(closed, at('18:00'))).toBe(false);
    const lunch = day(periods, {
      overrides: override('special_hours', 11 * 60),
    });
    expect(isWatchedTime(lunch, at('11:30'))).toBe(true);
    expect(isWatchedTime(lunch, at('18:00'))).toBe(false);
    const holiday = day(periods, {
      isHoliday: true,
      settings: { holidayRule: 'closed' } as Day['settings'],
    });
    expect(isWatchedTime(holiday, at('18:00'))).toBe(false);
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

describe('切れてから戻るまで', () => {
  const now = at('18:00');
  const watch = (
    agoMinutes: number,
    backMs: number | null | undefined,
    hasPending = false,
  ) => ({
    lastSeenMs: now - agoMinutes * MINUTE,
    hasPending,
    notice: backMs === undefined ? null : { id: 'n', backMs },
  });
  it.each([
    ['つながっている', watch(1, undefined), null],
    ['5 分切れた', watch(6, undefined), 'open'],
    ['知らせたあとも切れている', watch(20, null), null],
    ['戻った', watch(0, null), 'note_back'],
    ['戻って 1 分', watch(0, now - MINUTE), null],
    ['戻って 2 分、未送信なし', watch(0, now - 2 * MINUTE), 'close'],
    ['戻って 2 分、未送信あり', watch(0, now - 2 * MINUTE, true), null],
    ['未送信が残ったまま 15 分', watch(0, now - 15 * MINUTE, true), 'close'],
    ['戻ったあと、また切れた', watch(6, now - 8 * MINUTE), 'note_silent'],
    ['1 日来ない端末は、もう見張らない', watch(1500, null), 'note_back'],
  ])('%s', (_name, state, expected) => {
    expect(nextWatchStep(state, true, now)).toBe(expected);
  });

  it('営業時間の外では知らせを出さない。出ている知らせは下ろす', () => {
    expect(nextWatchStep(watch(6, undefined), false, now)).toBeNull();
    expect(nextWatchStep(watch(0, now - 2 * MINUTE), false, now)).toBe('close');
  });

  it('知らせが閉じるまで、ネットの受付を控える', () => {
    expect(isGuarded(watch(1, undefined), now)).toBe(false);
    expect(isGuarded(watch(6, undefined), now)).toBe(true);
    expect(isGuarded(watch(0, now - MINUTE), now)).toBe(true);
  });
});
