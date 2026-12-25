import {
  act,
  dinner,
  phone,
  staff,
  store,
  table,
} from '@shared/domain/ledger/__tests__/fixture';
import type { LedgerCommand } from '@shared/domain/ledger/commands';
import { decide } from '@shared/domain/ledger/decide';
import type { LedgerState } from '@shared/domain/ledger/types';
import { storeTimeline } from './store-timeline';

const lunch = {
  ...dinner,
  id: 'lunch',
  name: 'ランチ',
  startMinute: 11 * 60,
  endMinute: 15 * 60,
  lastEntryMinute: 14 * 60,
};
const tables = Array.from({ length: 16 }, (_, i) =>
  table(`T${i + 1}`, 1, 4, { sortOrder: i }),
);
const play = (state: LedgerState, ...commands: LedgerCommand[]) =>
  commands.reduce((current, command) => {
    const result = decide(current, command, staff());
    if (!result.ok) throw new Error(result.reason.code);
    return result.state;
  }, state);
const on = (id: string, time: string, tableId: string): LedgerCommand =>
  phone(id, time, 2, { tableIds: [tableId] });
/** 昼と夜の両方に予約がある、16 卓の店舗 */
const busy = (...more: LedgerCommand[]): LedgerState =>
  play(
    store({ tables, state: { periods: [lunch, dinner] } }),
    ...tables.map(({ id }) => on(`lunch-${id}`, '12:00', id)),
    ...['T10', 'T11', 'T12'].map((id) => on(`dinner-${id}`, '18:00', id)),
    on('late', '21:00', 'T13'),
    ...more,
  );
const barsOf = (timeline: ReturnType<typeof storeTimeline>) =>
  timeline.rows.flatMap((row) => row.bars);

describe('1 件の予約の前後を示す図', () => {
  it('昼と夜の両方に予約がある日でも、表示する時間帯と重なる予約だけを出す', () => {
    const timeline = storeTimeline(
      busy(on('target', '18:30', 'T14')),
      '試験食堂',
      'target',
    );
    expect(timeline).toMatchObject({
      startMinute: 17 * 60,
      endMinute: 22 * 60,
    });
    const bars = barsOf(timeline);
    expect(bars.length).toBeGreaterThan(1);
    for (const bar of bars) {
      expect(bar.startMinute).toBeLessThan(timeline.endMinute);
      expect(bar.endMinute).toBeGreaterThan(timeline.startMinute);
    }
  });

  it('対象の卓と、同じ時間帯に予約がある卓を優先し、卓の順に並べる', () => {
    const timeline = storeTimeline(
      busy(on('target', '18:30', 'T14')),
      '試験食堂',
      'target',
    );
    const labels = timeline.rows.map((row) => row.label);
    expect(labels).toHaveLength(8);
    expect(labels).toEqual(
      expect.arrayContaining(['T10', 'T11', 'T12', 'T13', 'T14']),
    );
    expect(labels).toEqual(
      tables.map(({ name }) => name).filter((name) => labels.includes(name)),
    );
  });

  it('キャンセルした予約の図も、その予約の前後だけを出す', () => {
    const state = busy(on('target', '18:30', 'T14'), act('target', 'cancel'));
    const timeline = storeTimeline(state, '試験食堂', 'target');
    expect(timeline).toMatchObject({
      startMinute: 17 * 60,
      endMinute: 22 * 60,
    });
    expect(barsOf(timeline).every((bar) => !bar.isTarget)).toBe(true);
    expect(barsOf(timeline).every((bar) => bar.startMinute >= 17 * 60)).toBe(
      true,
    );
  });
});

it('1 日の図は、営業時間の全体と、すべての予約を出す', () => {
  const timeline = storeTimeline(busy(), '試験食堂');
  expect(timeline).toMatchObject({ startMinute: 11 * 60, endMinute: 24 * 60 });
  expect(barsOf(timeline)).toHaveLength(20);
});
