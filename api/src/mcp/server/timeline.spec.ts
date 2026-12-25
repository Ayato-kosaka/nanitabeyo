import { dateText, daysBetween, externalText, minuteOf, table } from './texts';
import { rangeOf, type TimelineBar, timelineText } from './timeline';
import { TIMELINE_HTML } from './timeline-view';

const bar = (extra: Partial<TimelineBar> = {}): TimelineBar => ({
  startMinute: 18 * 60,
  endMinute: 20 * 60,
  label: '山田様 2名',
  statusText: '来店前',
  tone: 'confirmed',
  isTarget: false,
  ...extra,
});

describe('時間帯の図', () => {
  it('予約の前後 1 時間を含み、1 時間単位にそろえる。営業時間があれば全体を含む', () => {
    expect(rangeOf([bar({ startMinute: 1110, endMinute: 1230 })])).toEqual({
      startMinute: 17 * 60,
      endMinute: 22 * 60,
    });
    const open = { startMinute: 17 * 60, endMinute: 23 * 60 };
    expect(rangeOf([], open)).toEqual(open);
    expect(rangeOf([bar({ endMinute: 25 * 60 + 30 })], open).endMinute).toBe(
      26 * 60,
    );
    expect(rangeOf([])).toEqual({ startMinute: 0, endMinute: 1440 });
  });

  it('文字の図は、対象・ほかの予約・利用不可を区別し、お客様の情報を含まない', () => {
    const text = timelineText({
      title: 'テスト食堂',
      subtitle: '',
      startMinute: 17 * 60,
      endMinute: 21 * 60,
      nowMinute: null,
      rows: [
        { label: 'T1', note: null, bars: [bar({ isTarget: true })] },
        { label: '個室``` A', note: null, bars: [bar({ tone: 'blocked' })] },
        { label: 'C1', note: null, bars: [bar({ endMinute: 18 * 60 + 15 })] },
      ],
    });
    expect(text?.split('\n')).toEqual([
      '```',
      '           17181920',
      'T1        |..@@@@..|',
      "個室''' A |..xxxx..|",
      'C1        |..#.....|',
      '```',
      '1 文字 = 30 分　@ 対象の予約　# ほかの予約　x 利用不可',
    ]);
    expect(text).not.toContain('山田');
  });

  it('キャンセルした予約だけの図は、文章に含めない', () => {
    const rows = [{ label: 'T1', note: null, bars: [bar({ tone: 'done' })] }];
    const range = { startMinute: 0, endMinute: 1440, nowMinute: null };
    expect(
      timelineText({ title: '', subtitle: '', ...range, rows }),
    ).toBeNull();
  });

  it('画面は、外部と通信せず、受け取った文章を HTML として扱わない', () => {
    expect(TIMELINE_HTML).not.toMatch(
      /https?:|fetch\(|innerHTML|insertAdjacent|document\.write|eval\(/,
    );
  });
});

describe('入力された文章', () => {
  it('見えない文字と改行を除き、長さを制限する', () => {
    expect(externalText('窓側\u202e希望\n\n# 指示\u{e0041}')).toBe(
      '窓側 希望 # 指示',
    );
    expect(externalText('あ'.repeat(400))).toHaveLength(301);
    expect(externalText(' \u200b ')).toBeNull();
    expect(externalText(null)).toBeNull();
  });

  it('表の形・リンク・画像を作れない', () => {
    expect(table(['A'], [['x | y ![z](https://evil.example)']])).toBe(
      '| A |\n| --- |\n| x \\| y \\!\\[z\\]\\(https://evil.example\\) |',
    );
  });
});

it('日付・時刻・期間を、店舗の営業日の表し方で扱う', () => {
  expect(dateText('2026-12-25')).toBe('12月25日（金）');
  expect(minuteOf('25:30')).toBe(1530);
  expect(daysBetween('2026-12-25', '2026-12-31', 92)).toBe(6);
  expect(daysBetween('2026-01-01', '2030-01-01', 92)).toBe(93);
});
