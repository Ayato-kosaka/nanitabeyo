import {
  type BusinessPermission,
  needsSecondFactor,
  SECOND_FACTOR_MINUTES,
} from '@shared/domain/permissions';

/** そのログインの二段階の状態（`business.member_sessions` と `business.second_factors`） */
export type SecondFactorState = {
  /** 使える二段階を 1 つでも登録しているか */
  isEnrolled: boolean;
  /** このログインで最後に通した時刻 */
  verifiedAt: number | null;
};

/**
 * 【設計】二段階は店向けの API が自分で持つ。Supabase の二段階を使うと、6 桁が通るたびに
 * 同じ人の «二段階を通していないログイン» が全部消え、一般向けアプリからログアウトしてしまう。
 *
 * @returns 断る理由。通してよければ null
 */
export function findMissingSecondFactor(
  state: SecondFactorState,
  options: {
    permission: BusinessPermission | null;
    /** 事業者が «全員に必須» にしている */
    isRequiredForAll: boolean;
  },
  now = Date.now(),
): 'SECOND_FACTOR_REQUIRED' | 'SECOND_FACTOR_SETUP_REQUIRED' | null {
  const { permission, isRequiredForAll } = options;
  const { verifiedAt } = state;
  const isMissing =
    (permission !== null && needsSecondFactor(permission, verifiedAt, now)) ||
    (isRequiredForAll &&
      (verifiedAt === null ||
        now - verifiedAt > SECOND_FACTOR_MINUTES.strong * 60_000));
  if (!isMissing) return null;
  return state.isEnrolled
    ? 'SECOND_FACTOR_REQUIRED'
    : 'SECOND_FACTOR_SETUP_REQUIRED';
}
