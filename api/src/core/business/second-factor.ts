import type { BusinessPermission } from '@shared/domain/permissions';

const MINUTE = 60_000;
/** 二段階の確認が «どれだけ新しければよいか» */
const STRONG = 12 * 60 * MINUTE;
const STRONGEST = 10 * MINUTE;

/**
 * #2194 二段階の確認を求める操作。台帳を見る・予約を動かす、では求めない（現場が毎日止まる）。
 * 求めるのは «客の情報を持ち出せる・お金の行き先が変わる・人を増やせる» 操作だけ。
 */
const REQUIRED_WITHIN: Partial<Record<BusinessPermission, number>> = {
  'guest:export': STRONG,
  'integration:write': STRONG,
  'member:write': STRONG,
  'guest_payment:refund': STRONG,
  'ads:pay': STRONG,
  'payout_account:write': STRONGEST,
  'billing:write': STRONGEST,
  'agreement:sign': STRONGEST,
  'store:close': STRONGEST,
};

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
  const within = options.permission
    ? REQUIRED_WITHIN[options.permission]
    : undefined;
  if (within === undefined && !options.isRequiredForAll) return null;
  if (!state.isEnrolled) return 'SECOND_FACTOR_SETUP_REQUIRED';
  if (state.verifiedAt === null) return 'SECOND_FACTOR_REQUIRED';
  return now - state.verifiedAt <= (within ?? STRONG)
    ? null
    : 'SECOND_FACTOR_REQUIRED';
}
