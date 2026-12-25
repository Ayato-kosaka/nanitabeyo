import {
  REWARD_TERMS_VERSION,
  type RewardAccountState,
} from '@shared/contracts/ads';
import type {
  creator_accounts,
  rule_versions,
} from '../../../../../shared/prisma/client';
import { toRewardTerms } from './campaign-rows';

export type AgreedAccount = Pick<
  creator_accounts,
  'status' | 'terms_version'
> & { rule_versions: rule_versions | null };

const termsOf = (rule: rule_versions): string => {
  const { ruleVersion: _, ...terms } = toRewardTerms(rule);
  return JSON.stringify(terms);
};

/**
 * #2280 投稿者が、いまの報酬の条件に同意しているか。
 *
 * 【設計】文言の版と、画面に表示した数値（分配率・上限・点数・振込日・最低額・手数料）の両方を比べる。
 * 規則の版の番号では比べない。店舗の料金だけを変えた版で、投稿者に同意を求め直さないため。
 */
export const hasAgreedTo = (
  account: Omit<AgreedAccount, 'status'>,
  rule: rule_versions | null,
): boolean =>
  account.terms_version === REWARD_TERMS_VERSION &&
  (rule === null ||
    (account.rule_versions !== null &&
      termsOf(account.rule_versions) === termsOf(rule)));

/** 条件が変わったら、同意し直すまで «手続き中» とする */
export function accountStateOf(
  account: AgreedAccount | null,
  rule: rule_versions | null,
): RewardAccountState {
  if (!account) return 'none';
  if (account.status === 'suspended') return 'suspended';
  return account.status === 'active' && hasAgreedTo(account, rule)
    ? 'active'
    : 'incomplete';
}
