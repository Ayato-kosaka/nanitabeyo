import { duplicateGroups, type DuplicateRow } from './duplicate-groups';

const row = (
  rootId: string,
  name: string,
  extra: Partial<DuplicateRow> = {},
): DuplicateRow => ({
  rootId,
  name,
  nameKana: null,
  phone: null,
  email: null,
  ...extra,
});
const PHONE = '+819011112222';

describe('duplicateGroups', () => {
  it('電話と名前が同じ 3 件は、1 つの組になる', () => {
    expect(
      duplicateGroups([
        row('a', '見本 花子', { phone: PHONE }),
        row('b', '見本花子', { phone: PHONE, email: 'a@example.com' }),
        row('c', '見本　花子', { email: 'A@example.com' }),
        row('d', '別の 人', { phone: '+819099990000' }),
      ]),
    ).toEqual([{ reason: 'phone', certainty: 'likely', ids: ['a', 'b', 'c'] }]);
  });

  it('同じ電話でも名前が違えば «可能性» にとどめ、確かなものを先に出す', () => {
    expect(
      duplicateGroups([
        row('a', '見本 花子', { phone: PHONE }),
        row('b', '見本 太郎', { phone: PHONE }),
        row('c', '試験 一郎', { email: 'x@example.com' }),
        row('d', '試験 一郎', { email: 'x@example.com' }),
      ]),
    ).toEqual([
      { reason: 'email', certainty: 'likely', ids: ['c', 'd'] },
      { reason: 'phone', certainty: 'possible', ids: ['a', 'b'] },
    ]);
  });

  it('名前だけの一致は、電話の無い人がいるときに限る', () => {
    const [a, b] = [
      row('a', '見本 花子', { phone: PHONE }),
      row('b', '見本 花子', { phone: '+819033334444' }),
    ];
    expect(duplicateGroups([a, b])).toEqual([]);
    expect(duplicateGroups([a, row('c', '見本 花子')])).toEqual([
      { reason: 'name', certainty: 'possible', ids: ['a', 'c'] },
    ]);
    expect(
      duplicateGroups([
        row('d', '見本 花子', { nameKana: 'ミホン ハナコ' }),
        row('e', 'みほん はなこ', { nameKana: 'みほん はなこ' }),
      ]),
    ).toEqual([{ reason: 'name', certainty: 'possible', ids: ['d', 'e'] }]);
  });

  it('まとめた人の番号でも見つかり、まとめ済みの人どうしは出さない', () => {
    expect(
      duplicateGroups([
        row('a', '見本 花子', { phone: PHONE }),
        row('a', '見本 花子', { phone: '+819055556666' }),
        row('b', '見本 花子', { phone: '+819055556666' }),
      ]),
    ).toEqual([{ reason: 'phone', certainty: 'likely', ids: ['a', 'b'] }]);
    expect(
      duplicateGroups([
        row('a', '見本 花子', { phone: PHONE }),
        row('a', '見本 花子', { phone: PHONE }),
      ]),
    ).toEqual([]);
  });

  it('大勢で使う番号は手がかりにしない', () => {
    const rows = Array.from({ length: 11 }, (_, n) =>
      row(`p${n}`, `担当 ${String.fromCharCode(0x4e00 + n)}郎`, {
        phone: PHONE,
      }),
    );
    expect(duplicateGroups(rows)).toEqual([]);
  });
});
