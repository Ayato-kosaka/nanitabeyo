import type { StoreCopyChange } from '@shared/contracts/company';
import type { StoreHours, StoreReception } from '@shared/contracts/stores';
import { formatMinute } from '@shared/domain/serviceDate';
import type { HoursSlot } from '@shared/domain/storeHours';

/** #2194 店舗のコピーの前に見せる「何が変わるか」。項目の名前は、それぞれの設定の画面と同じにする */
type Column<T> = readonly [label: string, value: (row: T) => string];

const NONE = '設定なし';
const DAYS = ['日', '月', '火', '水', '木', '金', '土'] as const;
const minutesText = (value: number | null) =>
  value === null
    ? NONE
    : value > 0 && value % 1440 === 0
      ? `${value / 1440}日`
      : value >= 60 && value % 60 === 0
        ? `${value / 60}時間`
        : `${value}分`;
const limitText = (value: number | null, unit: string) =>
  value === null ? '上限なし' : `${value}${unit}`;
const onOff = (value: boolean) => (value ? 'あり' : 'なし');
/** 長い文は、違うことが分かる長さまで */
const shorten = (value: string | null) => {
  if (!value) return NONE;
  const text = value.replace(/\s+/g, ' ');
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
};

function compare<T>(
  part: StoreCopyChange['part'],
  columns: readonly Column<T>[],
  source: T,
  target: T,
): StoreCopyChange[] {
  return columns.map(([label, value]) => {
    const [before, after] = [value(target), value(source)];
    return {
      part,
      label,
      kind: before === after ? 'same' : 'replace',
      before,
      after,
    };
  });
}

const RECEPTION: readonly Column<StoreReception>[] = [
  [
    '予約の確定',
    (r) =>
      r.webConfirmMode === 'instant'
        ? 'すぐ確定する'
        : '店舗が確認してから確定する',
  ],
  ['承認の期限', (r) => `${r.requestExpireHours}時間以内`],
  ['受ける人数', (r) => `${r.webMinParty}〜${r.webMaxParty}名`],
  [
    '予約の締切',
    (r) =>
      r.webLeadMinutes === 0
        ? '直前まで'
        : `${minutesText(r.webLeadMinutes)}前まで`,
  ],
  ['受付を始める時期', (r) => `${r.webMaxDaysAhead}日先まで`],
  [
    '変更とキャンセルの期限',
    (r) =>
      r.webChangeDeadlineMinutes === 0
        ? '直前まで'
        : `${minutesText(r.webChangeDeadlineMinutes)}前まで`,
  ],
  ['予約時刻の間隔', (r) => `${r.slotMinutes}分ごと`],
  [
    '滞在時間',
    (r) =>
      [
        `標準 ${r.defaultDurationMinutes}分`,
        ...r.durations.map(
          (row) =>
            `${row.minParty}〜${row.maxParty}名 ${row.durationMinutes}分${row.shortMinutes ? `（最短 ${row.shortMinutes}分）` : ''}`,
        ),
      ].join(' / '),
  ],
  ['片付けの時間', (r) => minutesText(r.turnoverMinutes || null)],
  ['同じ時刻に来店する組数', (r) => limitText(r.arrivalMaxGroups, '組')],
  ['同じ時刻に来店する人数', (r) => limitText(r.arrivalMaxCovers, '名')],
  ['同時に店内にいる人数', (r) => limitText(r.concurrentMaxCovers, '名')],
  ['キャンセル待ちの受付', (r) => onOff(r.waitlistEnabled)],
  [
    '席割りを確定する時刻',
    (r) =>
      r.freezeMinutesBeforeOpen === 0
        ? '開店の時刻'
        : `開店の${minutesText(r.freezeMinutesBeforeOpen)}前`,
  ],
  ['予約時の確認事項', (r) => shorten(r.guestNotePrompt)],
  ['キャンセルについて', (r) => shorten(r.cancelPolicyText)],
];
export const receptionChanges = (
  source: StoreReception,
  target: StoreReception,
): StoreCopyChange[] =>
  // 省略して見せる文は、省略したところだけが違うことがある
  compare('reception', RECEPTION, source, target).map((row) =>
    row.label === 'キャンセルについて' &&
    source.cancelPolicyText !== target.cancelPolicyText
      ? { ...row, kind: 'replace' }
      : row,
  );

const slotsText = (slots: readonly HoursSlot[]) =>
  slots.length === 0
    ? '定休日'
    : slots
        .map(
          (slot) =>
            `${formatMinute(slot.openMinute)}〜${formatMinute(slot.closeMinute)}`,
        )
        .join('、');
const lastOrderText = (minutes: number | null) =>
  minutes === null
    ? NONE
    : minutes === 0
      ? '閉店時刻まで'
      : `閉店の${minutes}分前`;
const HOURS: readonly Column<StoreHours>[] = [
  ...[1, 2, 3, 4, 5, 6, 0].map(
    (day): Column<StoreHours> => [
      `${DAYS[day]}曜日の営業時間`,
      (h) => slotsText(h.week[day] ?? []),
    ],
  ),
  ['ラストオーダー（料理）', (h) => lastOrderText(h.lastOrderFoodMinutes)],
  ['ラストオーダー（飲み物）', (h) => lastOrderText(h.lastOrderDrinkMinutes)],
  [
    '祝日の営業',
    (h) =>
      ({ as_weekday: '曜日どおり', as_sunday: '日曜と同じ', closed: '休業' })[
        h.holidayRule
      ],
  ],
  [
    'ネット予約の時間帯',
    (h) =>
      h.periods.length === 0
        ? NONE
        : h.periods
            .map(
              (p) =>
                `${p.name} ${p.daysOfWeek.map((day) => DAYS[day]).join('')} ${formatMinute(p.startMinute)}〜${formatMinute(p.lastEntryMinute)}`,
            )
            .join(' / '),
  ],
];
export const hoursChanges = (source: StoreHours, target: StoreHours) =>
  compare('hours', HOURS, source, target);

// ---- お客様への連絡 ----

export type TemplateRow = {
  kind: string;
  channel: string;
  language: string;
  is_enabled: boolean;
  subject: string | null;
  body: string | null;
};
export type MessageSettingsRow = {
  remind_enabled: boolean;
  remind_hours_before: number;
};
type Messages = {
  templates: readonly TemplateRow[];
  settings: MessageSettingsRow;
};
const KINDS: Readonly<Record<string, string>> = {
  confirmed: '予約の確定',
  requested: '仮予約の受付（承認待ち）',
  request_declined: '予約のお断り',
  changed: '予約の変更',
  cancelled: '予約の取消',
  reminder: '来店前の確認',
  waitlist_open: '空席のお知らせ',
  walk_in_ready: '順番のお知らせ',
  payment_request: '支払いのお願い',
  fee_charged: 'キャンセル料の受領',
  thanks: '来店のお礼',
  closure: '臨時休業',
};
const LANGUAGES: Readonly<Record<string, string>> = {
  ja: '日本語',
  en: '英語',
  ko: '韓国語',
  zh: '中国語',
};
const keyOf = (row: TemplateRow) =>
  `${row.kind}:${row.channel}:${row.language}`;

export function messageChanges(
  source: Messages,
  target: Messages,
): StoreCopyChange[] {
  const reminder = ({ settings }: Messages) =>
    settings.remind_enabled
      ? `来店の${settings.remind_hours_before}時間前に送信する`
      : '送信しない';
  const from = new Map(source.templates.map((row) => [keyOf(row), row]));
  const to = new Map(target.templates.map((row) => [keyOf(row), row]));
  const templates = [...new Set([...from.keys(), ...to.keys()])].map(
    (key): StoreCopyChange => {
      const [next, current] = [from.get(key), to.get(key)];
      const row = (next ?? current)!;
      const text = (value: TemplateRow | undefined) =>
        value ? shorten(value.body) : '標準の文';
      const isSame =
        next?.body === current?.body &&
        next?.subject === current?.subject &&
        next?.is_enabled === current?.is_enabled;
      return {
        part: 'messages',
        label: `${KINDS[row.kind] ?? row.kind}（${row.channel === 'sms' ? 'SMS' : 'メール'}・${LANGUAGES[row.language] ?? row.language}）`,
        kind: isSame ? 'same' : 'replace',
        before: text(current),
        after: text(next),
      };
    },
  );
  return [
    ...compare('messages', [['来店前の確認の送信', reminder]], source, target),
    ...templates,
  ];
}
