import { classifyFailure } from './payment-gateway';
import { paymentsMode } from './payment-gateways';

describe('決済の相手の選び方', () => {
  const mode = (
    API_NODE_ENV: string,
    PAYMENTS_PROVIDER?: 'off' | 'fake' | 'stripe',
    STRIPE_SECRET_KEY?: string,
  ) => paymentsMode({ API_NODE_ENV, PAYMENTS_PROVIDER, STRIPE_SECRET_KEY });

  it('何も決めていなければ、本番は使わない・ほかはお試し', () => {
    expect(mode('production')).toBe('off');
    expect(mode('development')).toBe('fake');
  });
  it('本番でお試し・本番以外で本番の鍵・鍵の入れ忘れは、起動させない', () => {
    expect(() => mode('production', 'fake')).toThrow(
      'PAYMENTS_FAKE_IN_PRODUCTION',
    );
    expect(() => mode('development', 'stripe', 'sk_live_x')).toThrow(
      'STRIPE_KEY_MODE_MISMATCH',
    );
    expect(() => mode('production', 'stripe', 'sk_test_x')).toThrow(
      'STRIPE_KEY_MODE_MISMATCH',
    );
    expect(() => mode('production', 'stripe')).toThrow(
      'STRIPE_SECRET_KEY_MISSING',
    );
    expect(mode('production', 'stripe', 'rk_live_x')).toBe('stripe');
    expect(mode('development', 'stripe', 'sk_test_x')).toBe('stripe');
  });
  it('時間をおけば通る断りだけを試し直す。本人確認・使えないカード・不明は客に頼む', () => {
    expect(classifyFailure('insufficient_funds')).toBe('retry_later');
    for (const code of [
      'authentication_required',
      'stolen_card',
      'generic_decline',
      'expired_card',
      null,
    ]) {
      expect(classifyFailure(code)).toBe('needs_guest');
    }
  });
});
