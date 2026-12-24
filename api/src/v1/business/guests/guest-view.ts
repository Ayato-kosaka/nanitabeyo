import type {
  GuestCard,
  GuestDuplicate,
  GuestHidden,
  MaskedContact,
} from '@shared/contracts/guests';
import { autoTagsOf } from '@shared/domain/guest';
import type { BusinessPermission } from '@shared/domain/permissions';
import {
  isTextable,
  lastDigits,
  maskRecipient,
} from '@shared/domain/messaging';
import type { guests } from '../../../../../shared/prisma/client';

/**
 * #2194 顧客の行を、見る人に見せる形にする。
 *
 * 【設計】統合しても行は動かさず、`merged_into_id` で «まとめた人» を指すだけにする。見るときに
 * まとめた全員の行から 1 人分を組み立てるので、分けると何も失わずに元へ戻る。
 */
type Permissions = ReadonlySet<BusinessPermission>;
export type Viewer = {
  permissions: Permissions;
  nowMs: number;
  /** 店の今日。誕生日を数える */
  today: string;
};
/** まとめ役の行と、まとめられた行 */
export type GuestGroup = { root: guests; merged: readonly guests[] };

export const groupRows = ({ root, merged }: GuestGroup) => [root, ...merged];
export const groupIds = (group: GuestGroup) =>
  groupRows(group).map((row) => row.id);

const dateMs = (date: Date | null) => date?.getTime() ?? null;
const latest = (values: readonly (number | null)[]) => {
  const known = values.filter((value) => value !== null);
  return known.length === 0 ? null : Math.max(...known);
};
const earliest = (values: readonly (number | null)[]) => {
  const known = values.filter((value) => value !== null);
  return known.length === 0 ? null : Math.min(...known);
};
export const isoDate = (date: Date | null) =>
  date?.toISOString().slice(0, 10) ?? null;
const union = (lists: readonly (readonly string[])[]) => [
  ...new Set(lists.flat()),
];

/** まとめ役の値を先に、無ければまとめた人の値を使う */
export const firstOf = <K extends keyof guests>(group: GuestGroup, key: K) =>
  groupRows(group).find((row) => row[key] !== null)?.[key] ?? null;

export function hiddenFrom(permissions: Permissions): GuestHidden[] {
  return [
    ...(permissions.has('guest:read_contact') ? [] : (['contact'] as const)),
    ...(permissions.has('guest:read_sensitive')
      ? []
      : (['sensitive'] as const)),
    ...(permissions.has('analytics:read_sales') ? [] : (['spend'] as const)),
  ];
}

export function toCard(group: GuestGroup, viewer: Viewer): GuestCard {
  const { root } = group;
  const rows = groupRows(group);
  const canReadSensitive = viewer.permissions.has('guest:read_sensitive');
  const numbers = {
    // 集計の控えは «まとめ役» の行に全員ぶんが入る。前の台帳の回数だけは行ごとに持つ
    visitCount:
      root.visit_count +
      rows.reduce((sum, row) => sum + row.imported_visit_count, 0),
    noShowCount: root.no_show_count,
    lastVisitMs: latest([
      dateMs(root.last_visit_at),
      ...rows.map((row) => dateMs(row.imported_last_visit_on)),
    ]),
  };
  return {
    id: root.id,
    name: root.name,
    nameKana: firstOf(group, 'name_kana'),
    company: firstOf(group, 'company'),
    phoneLast4: lastDigits(firstOf(group, 'phone_e164')),
    ...numbers,
    allergies: canReadSensitive ? union(rows.map((row) => row.allergies)) : [],
    tags: union(rows.map((row) => row.tags)),
    autoTags: autoTagsOf(
      { ...numbers, birthday: isoDate(firstOf(group, 'birthday')) },
      viewer.nowMs,
      viewer.today,
    ),
    isVip: rows.some((row) => row.is_vip),
    // 受付停止のフラグは理由と一緒に、店の人だけが見る
    isBlocked: canReadSensitive && rows.some((row) => row.is_blocked),
  };
}

export function toMaskedContact(group: GuestGroup): MaskedContact {
  const phone = firstOf(group, 'phone_e164');
  const email = firstOf(group, 'email');
  return {
    phoneLast4: lastDigits(phone),
    emailMasked: email ? maskRecipient('email', email) : null,
    isTextable: isTextable(phone),
  };
}

export const firstVisitOf = (group: GuestGroup) =>
  earliest([
    dateMs(group.root.first_visit_at),
    ...groupRows(group).map((row) => dateMs(row.imported_first_visit_on)),
  ]);

/** なぜ «同じ人かもしれない» と出したか */
export function duplicateReason(
  mine: GuestGroup,
  other: GuestGroup,
): GuestDuplicate['reason'] {
  const shares = (key: 'phone_e164' | 'email') =>
    groupRows(mine).some(
      (row) =>
        row[key] !== null && groupRows(other).some((o) => o[key] === row[key]),
    );
  if (shares('phone_e164')) return 'phone';
  return shares('email') ? 'email' : 'name';
}
