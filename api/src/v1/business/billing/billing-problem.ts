import type { BillingProblem } from '@shared/contracts/billing';

/** 決済会社の理由を、店舗が次に何をすればよいかで分ける。細かい理由は画面に出さない */
export function problemOf(code: string | null): BillingProblem | null {
  if (code === null) return null;
  if (code === 'no_card' || code === 'missing') return 'no_card';
  if (code === 'insufficient_funds') return 'insufficient_funds';
  if (code === 'expired_card') return 'expired_card';
  if (
    code === 'authentication_required' ||
    code === 'invoice_payment_intent_requires_action'
  ) {
    return 'authentication_required';
  }
  if (code === 'setup_intent_authentication_failure') return 'try_again';
  return 'declined';
}
