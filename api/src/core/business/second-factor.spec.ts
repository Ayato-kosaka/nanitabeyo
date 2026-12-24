import { findMissingSecondFactor } from './second-factor';

const NOW = Date.parse('2026-12-25T12:00:00+09:00');
const ago = (minutes: number) => ({
  isEnrolled: true,
  verifiedAt: NOW - minutes * 60_000,
});
const none = { isEnrolled: false, verifiedAt: null };
const find = (
  state: Parameters<typeof findMissingSecondFactor>[0],
  permission: Parameters<typeof findMissingSecondFactor>[1]['permission'],
  isRequiredForAll = false,
) => findMissingSecondFactor(state, { permission, isRequiredForAll }, NOW);

describe('findMissingSecondFactor', () => {
  it('ふだんの台帳の操作では求めない', () => {
    expect(find(none, 'reservation:write')).toBeNull();
    expect(find(none, null)).toBeNull();
  });

  it('強さごとに、12 時間・10 分より古い確認を断る', () => {
    const required = 'SECOND_FACTOR_REQUIRED';
    expect(find(ago(12 * 60), 'guest:export')).toBeNull();
    expect(find(ago(12 * 60 + 1), 'guest:export')).toBe(required);
    expect(find(ago(10), 'payout_account:write')).toBeNull();
    expect(find(ago(11), 'payout_account:write')).toBe(required);
  });

  it('登録していない人には、登録を求める', () => {
    const setup = 'SECOND_FACTOR_SETUP_REQUIRED';
    expect(find(none, 'guest:export')).toBe(setup);
    expect(find(none, 'reservation:read', true)).toBe(setup);
  });

  it('全員に必須の事業者では、見るだけの操作にも 12 時間以内の確認が要る', () => {
    expect(find(ago(60), 'reservation:read', true)).toBeNull();
    expect(find(ago(13 * 60), 'reservation:read', true)).toBe(
      'SECOND_FACTOR_REQUIRED',
    );
  });
});
