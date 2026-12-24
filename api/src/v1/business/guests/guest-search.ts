import type { GuestFilter, GuestListInput } from '@shared/contracts/guests';
import {
  BIRTHDAY_DAYS,
  LAPSED_DAYS,
  LAPSED_MIN_VISITS,
  REGULAR_VISITS,
  REPEATED_NO_SHOWS,
} from '@shared/domain/guest';
import { nameKey, toKatakana, VARIANT_MAP } from '@shared/domain/import/text';
import { Prisma } from '../../../../../shared/prisma/client';

type Sql = Prisma.Sql;
const { sql } = Prisma;

const KANA_FROM = Array.from({ length: 86 }, (_, i) =>
  String.fromCharCode(0x3041 + i),
).join('');
const [VARIANT_FROM, VARIANT_TO] = [
  [...VARIANT_MAP.keys()].join(''),
  [...VARIANT_MAP.values()].join(''),
];

/**
 * DB の名前を nameKey（shared/domain/import/text）と同じ «比べる形» にする。空白・中点・全角半角・
 * 異体字・ひらがなとカタカナの差を消す。変換の表は nameKey のものをそのまま渡す（2 つに書かない）。
 */
const keyOf = (column: Sql) => sql`
  translate(lower(regexp_replace(normalize(coalesce(${column}, ''), NFKC), '[[:space:]・.,''’‐=()-]', '', 'g')),
    ${VARIANT_FROM + KANA_FROM}, ${VARIANT_TO + toKatakana(KANA_FROM)})`;
const contains = (text: string) => `%${text.replace(/[\\%_]/g, '\\$&')}%`;

/** 打った文字に合う行か。まとめられた人の名前でも見つかる */
export function matchesText(q: string, canReadContact: boolean): Sql {
  const digits = q.normalize('NFKC').replace(/[^\d]/g, '');
  const isPhone = digits.length >= 4 && /^[\d\s+()\-‐ー－]+$/.test(q);
  if (isPhone) {
    // 下 4 桁は一覧にも出ている。それより長い番号で当てられるのは、連絡先を見られる人だけ
    return digits.length === 4 || !canReadContact
      ? sql`g.phone_e164 LIKE ${`%${digits.slice(-4)}`}`
      : sql`g.phone_e164 LIKE ${contains(digits.replace(/^0+/, ''))}`;
  }
  if (q.includes('@')) {
    return canReadContact
      ? sql`g.email::text ILIKE ${contains(q)}`
      : sql`false`;
  }
  const key = toKatakana(nameKey(q));
  if (key === '') return sql`true`;
  return sql`(${keyOf(sql`g.name`)} LIKE ${contains(key)}
    OR ${keyOf(sql`g.name_kana`)} LIKE ${contains(key)}
    OR ${keyOf(sql`g.company`)} LIKE ${contains(key)})`;
}

/** 絞り込み。基準の数は shared/domain/guest と同じものを使い、一覧の表示とずれないようにする */
export function matchesFilter(filter: GuestFilter, today: string): Sql {
  switch (filter) {
    case 'allergy':
      return sql`l.has_allergy`;
    case 'vip':
      return sql`l.is_vip`;
    case 'blocked':
      return sql`l.is_blocked`;
    case 'regular':
      return sql`l.visits >= ${REGULAR_VISITS}
        AND COALESCE(l.last_visit_at >= now() - make_interval(days => ${LAPSED_DAYS}), true)`;
    case 'lapsed':
      return sql`l.visits >= ${LAPSED_MIN_VISITS} AND l.last_visit_at < now() - make_interval(days => ${LAPSED_DAYS})`;
    case 'no_show':
      return sql`l.no_show_count >= ${REPEATED_NO_SHOWS}`;
    case 'birthday':
      // 今日から何日か後に、誕生日と同じ «月日» が来るか。2 月 29 日は、うるう年でない年は 2 月 28 日
      return sql`EXISTS (SELECT 1 FROM generate_series(0, ${BIRTHDAY_DAYS}) n
        WHERE to_char(${today}::text::date + n, 'MM-DD') = to_char(l.birthday, 'MM-DD')
          OR (to_char(l.birthday, 'MM-DD') = '02-29' AND to_char(${today}::text::date + n, 'MM-DD') = '02-28'
            AND to_char(${today}::text::date + n + 1, 'MM-DD') = '03-01'))`;
    case 'duplicate':
      return sql`l.is_duplicate`;
  }
}

type SortKey = { value: Sql; isDescending: boolean };
const SORTS: Record<GuestListInput['sort'], SortKey> = {
  last_visit: {
    value: sql`COALESCE(extract(epoch FROM l.last_visit_at), 0)::double precision`,
    isDescending: true,
  },
  visits: { value: sql`l.visits::double precision`, isDescending: true },
  created: {
    value: sql`extract(epoch FROM l.created_at)::double precision`,
    isDescending: true,
  },
  name: { value: sql`l.sort_name`, isDescending: false },
};

type Cursor = [value: string | number, id: string];
export const encodeCursor = (cursor: Cursor) =>
  Buffer.from(JSON.stringify(cursor)).toString('base64url');
export function decodeCursor(text: string | undefined): Cursor | null {
  if (!text) return null;
  try {
    const cursor = JSON.parse(
      Buffer.from(text, 'base64url').toString(),
    ) as Cursor;
    const isValid =
      Array.isArray(cursor) &&
      ['string', 'number'].includes(typeof cursor[0]) &&
      /^[0-9a-f-]{36}$/.test(cursor[1]);
    return isValid ? cursor : null;
  } catch {
    return null;
  }
}

export type ListedGuest = {
  id: string;
  sort_value: number | string;
  /** 合う人数。1 ページ目だけ数える */
  total: number;
};
/** 一覧の 1 ページぶんの ID */
export function listQuery(
  organizationId: string,
  input: GuestListInput,
  options: {
    canReadContact: boolean;
    canReadSensitive: boolean;
    today: string;
  },
): Sql {
  const org = sql`${organizationId}::uuid`;
  const { value, isDescending } = SORTS[input.sort];
  const cursor = decodeCursor(input.cursor);
  const after = !cursor
    ? sql`true`
    : typeof cursor[0] === 'number'
      ? sql`(${value}, l.id) < (${cursor[0]}::double precision, ${cursor[1]}::uuid)`
      : sql`(${value}, l.id) > (${cursor[0]}, ${cursor[1]}::uuid)`;
  // 伏せている項目（アレルギー・受付停止）で絞れると、だれに付いているか分かってしまう
  const isHiddenFilter =
    !options.canReadSensitive &&
    (input.filter === 'allergy' || input.filter === 'blocked');
  const order = isDescending ? sql`DESC` : sql`ASC`;
  return sql`
    WITH hit AS (
      SELECT DISTINCT COALESCE(g.merged_into_id, g.id) AS id FROM booking.guests g
      WHERE g.organization_id = ${org} AND g.anonymized_at IS NULL
        AND ${input.q ? matchesText(input.q, options.canReadContact) : sql`true`}
        AND ${input.tag ? sql`${input.tag} = ANY(g.tags)` : sql`true`}
    ), merged AS (
      SELECT m.merged_into_id AS id, SUM(m.imported_visit_count)::int AS imported_visits,
        MAX(m.imported_last_visit_on) AS imported_last, bool_or(m.is_vip) AS is_vip, bool_or(m.is_blocked) AS is_blocked,
        bool_or(cardinality(m.allergies) > 0) AS has_allergy
      FROM booking.guests m WHERE m.organization_id = ${org} AND m.merged_into_id IS NOT NULL GROUP BY 1
    ), l AS (
      SELECT g.id, g.created_at, g.birthday, g.no_show_count,
        COALESCE(NULLIF(g.name_kana, ''), g.name) AS sort_name,
        g.visit_count + g.imported_visit_count + COALESCE(m.imported_visits, 0) AS visits,
        GREATEST(g.last_visit_at, g.imported_last_visit_on::timestamptz, m.imported_last::timestamptz) AS last_visit_at,
        g.is_vip OR COALESCE(m.is_vip, false) AS is_vip,
        g.is_blocked OR COALESCE(m.is_blocked, false) AS is_blocked,
        cardinality(g.allergies) > 0 OR COALESCE(m.has_allergy, false) AS has_allergy,
        ${
          input.filter === 'duplicate'
            ? sql`EXISTS (SELECT 1 FROM booking.guests o WHERE o.organization_id = ${org} AND o.merged_into_id IS NULL
                AND o.id <> g.id AND o.phone_e164 = g.phone_e164)
              OR EXISTS (SELECT 1 FROM booking.guests o WHERE o.organization_id = ${org} AND o.merged_into_id IS NULL
                AND o.id <> g.id AND o.email = g.email)`
            : sql`false`
        } AS is_duplicate
      FROM hit JOIN booking.guests g ON g.id = hit.id LEFT JOIN merged m ON m.id = g.id
      WHERE g.anonymized_at IS NULL
    ), wanted AS (
      SELECT * FROM l WHERE ${
        isHiddenFilter
          ? sql`false`
          : input.filter
            ? matchesFilter(input.filter, options.today)
            : sql`true`
      }
    )
    SELECT l.id, ${value} AS sort_value,
      ${cursor ? sql`0` : sql`(SELECT count(*) FROM (SELECT 1 FROM wanted LIMIT 1000) x)::int`} AS total
    FROM wanted l WHERE ${after}
    ORDER BY ${value} ${order}, l.id ${order} LIMIT ${input.limit + 1}`;
}
