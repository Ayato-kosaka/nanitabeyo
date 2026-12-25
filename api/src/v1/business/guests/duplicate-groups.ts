import type {
  GuestDuplicate,
  GuestDuplicateGroup,
} from '@shared/contracts/guests';
import { isSamePersonKeys, personKeys } from '@shared/domain/import/person';
import { kanaKey, nameKey } from '@shared/domain/import/text';

/** 1 行 = 顧客 1 件。まとめた人の行は、まとめ役の rootId で渡す */
export type DuplicateRow = {
  rootId: string;
  name: string;
  nameKana: string | null;
  phone: string | null;
  email: string | null;
};
export type FoundGroup = Pick<GuestDuplicateGroup, 'reason' | 'certainty'> & {
  ids: readonly string[];
};
/** 代表電話のように大勢で使う番号は、同じ人の手がかりにならない */
export const MAX_SHARED = 10;
/** 短い名前・読みは、別の人でもよく一致する */
export const MIN_NAME = 3;
export const MIN_KANA = 5;

const ORDER: Record<GuestDuplicate['reason'], number> = {
  phone: 0,
  email: 1,
  name: 2,
};

/**
 * #2194 同じ人の可能性がある顧客を、組にして返す（確かなものから）。
 *
 * 【設計】
 * - 連絡先が同じでも、名前が違えば家族や会社の番号のことがある。確かなもの（likely）と分けて返し、自動ではまとめない。
 * - 名前だけの一致は、どちらかに電話が無いときに限る。両方に別々の番号があれば、同姓同名の別の人のほうが多い。
 */
export function duplicateGroups(rows: readonly DuplicateRow[]): FoundGroup[] {
  const people = new Map<string, DuplicateRow[]>();
  const buckets = new Map<string, Set<string>>();
  const put = (reason: GuestDuplicate['reason'], key: string, id: string) => {
    const name = `${reason}:${key}`;
    buckets.set(name, (buckets.get(name) ?? new Set()).add(id));
  };
  for (const row of rows) {
    people.set(row.rootId, [...(people.get(row.rootId) ?? []), row]);
    if (row.phone) put('phone', row.phone, row.rootId);
    if (row.email) put('email', row.email.toLowerCase(), row.rootId);
    const [name, kana] = [nameKey(row.name), kanaKey(row.nameKana)];
    if (name.length >= MIN_NAME) put('name', name, row.rootId);
    if (kana.length >= MIN_KANA) put('name', `kana:${kana}`, row.rootId);
  }
  const keysOf = new Map(
    [...people].map(([id, own]) => [id, own.map(personKeys)]),
  );
  const isSame = (a: string, b: string) =>
    keysOf
      .get(a)!
      .some((x) => keysOf.get(b)!.some((y) => isSamePersonKeys(x, y)));
  const phonesOf = (id: string) =>
    people.get(id)!.flatMap(({ phone }) => phone ?? []);

  const leader = new Map<string, string>();
  const find = (id: string): string => {
    const next = leader.get(id);
    return next === undefined || next === id ? id : find(next);
  };
  const reasonOf = new Map<string, GuestDuplicate['reason']>();
  const shared = [...buckets].flatMap(([key, ids]) =>
    ids.size >= 2 && ids.size <= MAX_SHARED
      ? [{ reason: key.split(':')[0] as GuestDuplicate['reason'], ids }]
      : [],
  );
  for (const { reason, ids } of shared) {
    if (reason === 'name') continue;
    for (const [a, b] of pairs([...ids])) {
      if (!isSame(a, b)) continue;
      const [x, y] = [find(a), find(b)];
      const known = [reasonOf.get(x), reasonOf.get(y), reason]
        .filter((value) => value !== undefined)
        .sort((m, n) => ORDER[m] - ORDER[n]);
      if (x !== y) leader.set(y, x);
      reasonOf.set(x, known[0]);
    }
  }

  const likely = new Map<string, string[]>();
  for (const id of people.keys()) {
    const top = find(id);
    if (reasonOf.has(top)) likely.set(top, [...(likely.get(top) ?? []), id]);
  }
  const found: FoundGroup[] = [...likely].map(([top, ids]) => ({
    reason: reasonOf.get(top)!,
    certainty: 'likely',
    ids,
  }));
  const seen = new Set<string>();
  for (const { reason, ids } of shared) {
    // すでに同じ組にいる人どうしは、もう出してある
    const others = [
      ...new Map([...ids].map((id) => [find(id), id] as const)).values(),
    ];
    const members =
      reason === 'name' ? withoutStrangers(others, phonesOf) : others;
    const key = [...members].sort().join();
    if (members.length < 2 || seen.has(key)) continue;
    seen.add(key);
    found.push({ reason, certainty: 'possible', ids: members });
  }
  return found.sort(
    (a, b) =>
      Number(b.certainty === 'likely') - Number(a.certainty === 'likely') ||
      ORDER[a.reason] - ORDER[b.reason],
  );
}

/** 電話のある人どうしは、番号が違うので別の人とみなす。電話の無い人がいる組だけを残す */
const withoutStrangers = (
  ids: readonly string[],
  phonesOf: (id: string) => string[],
) => (ids.some((id) => phonesOf(id).length === 0) ? ids : []);

function* pairs(ids: readonly string[]): Generator<[string, string]> {
  for (const [index, a] of ids.entries()) {
    for (const b of ids.slice(index + 1)) yield [a, b];
  }
}
