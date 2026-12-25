import { formatMinute } from '@shared/domain/serviceDate';

/** #2281 予約を時間帯の図（タイムライン）として表すデータ。画面（timeline-view.ts）と文章の両方が、これだけを読む */
export type TimelineBar = {
  /** 営業日の 0 時からの分 */
  startMinute: number;
  endMinute: number;
  label: string;
  statusText: string;
  tone: 'confirmed' | 'pending' | 'seated' | 'done' | 'blocked';
  /** 今回の操作の対象 */
  isTarget: boolean;
};
export type TimelineRow = {
  /** 卓の名前など */
  label: string;
  note: string | null;
  bars: TimelineBar[];
};
export type Timeline = {
  title: string;
  subtitle: string;
  startMinute: number;
  endMinute: number;
  /** 本日の図にだけ、現在の時刻を示す */
  nowMinute: number | null;
  rows: TimelineRow[];
};

type Span = Pick<TimelineBar, 'startMinute' | 'endMinute'>;

const HOUR = 60;
/** 図の左端と右端。予約の前後に 1 時間の余白を取り、1 時間単位にそろえる */
export function rangeOf(bars: readonly Span[], open: Span | null = null): Span {
  const starts = bars.map((bar) => bar.startMinute - HOUR);
  const ends = bars.map((bar) => bar.endMinute + HOUR);
  const start = open
    ? Math.min(open.startMinute, ...bars.map((bar) => bar.startMinute))
    : Math.min(...starts);
  const end = open
    ? Math.max(open.endMinute, ...bars.map((bar) => bar.endMinute))
    : Math.max(...ends);
  if (!Number.isFinite(start) || !Number.isFinite(end)) {
    return { startMinute: 0, endMinute: 24 * HOUR };
  }
  return {
    startMinute: Math.max(0, Math.floor(start / HOUR) * HOUR),
    endMinute: Math.ceil(end / HOUR) * HOUR,
  };
}

/** 終わりと始まりが同じ時刻なら、重なりとみなさない */
export const isOverlapping = (a: Span, b: Span): boolean =>
  a.startMinute < b.endMinute && b.startMinute < a.endMinute;

const STEP = 30;
/**
 * 画面の拡張に対応していない AI サービスへ返す、文字による時間帯の図。1 マスが 30 分。
 * 幅の等しい表示で読むため、コードの囲みに入れる。卓の名前と時刻だけを書き、お客様の情報は表に分ける。
 * 終わった予約（キャンセルなど）だけの図は、席を占めているように読めるため出さない。
 */
export function timelineText(timeline: Timeline): string | null {
  const { startMinute, endMinute, rows } = timeline;
  const bars = rows.flatMap((row) => row.bars);
  if (bars.length > 0 && bars.every((bar) => bar.tone === 'done')) return null;
  const cells = Math.ceil((endMinute - startMinute) / STEP);
  const width = Math.min(
    12,
    Math.max(4, ...rows.map((row) => widthOf(row.label))),
  );
  const hours = Array.from({ length: Math.ceil(cells / 2) }, (_, i) =>
    formatMinute(startMinute + i * HOUR)
      .split(':')[0]
      .padEnd(2),
  ).join('');
  const lines = rows.map((row) => {
    const line = Array.from({ length: cells }, (_, i) => {
      const from = startMinute + i * STEP;
      const cell = { startMinute: from, endMinute: from + STEP };
      const bar = row.bars.find((item) => isOverlapping(item, cell));
      if (!bar) return '.';
      return markOf(bar);
    }).join('');
    return `${pad(row.label, width)} |${line}|`;
  });
  const used = new Set(bars.map(markOf));
  const legend = LEGEND.filter(([mark]) => used.has(mark)).map(
    ([mark, text]) => `${mark} ${text}`,
  );
  return [
    '```',
    `${' '.repeat(width)}  ${hours}`,
    ...lines,
    '```',
    ['1 文字 = 30 分', ...legend].join('　'),
  ].join('\n');
}
const LEGEND = [
  ['@', '対象の予約'],
  ['#', 'ほかの予約'],
  ['x', '利用不可'],
] as const;
const markOf = (bar: TimelineBar) =>
  bar.isTarget ? '@' : bar.tone === 'blocked' ? 'x' : '#';

/** 全角は 2 マス分 */
const widthOf = (text: string) =>
  [...text].reduce((sum, char) => sum + (/[ -~｡-ﾟ]/.test(char) ? 1 : 2), 0);
function pad(text: string, width: number): string {
  let used = 0;
  let out = '';
  for (const char of text.replace(/`/g, "'")) {
    const next = widthOf(char);
    if (used + next > width) break;
    used += next;
    out += char;
  }
  return out + ' '.repeat(width - used);
}
