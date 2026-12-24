import Stripe = require('stripe');
import { env } from '../../../../core/config/env';
import {
  type ProviderEvent,
  type WebhookEndpoint,
  WebhookSignatureError,
} from './payment-gateway';

/** これより古い署名は受けない。盗まれた通知を後から送り直されないように */
const TOLERANCE_SECONDS = 300;

const secretOf = (endpoint: WebhookEndpoint): string | undefined =>
  ({
    platform: env.STRIPE_WEBHOOK_SECRET_PLATFORM,
    connect: env.STRIPE_WEBHOOK_SECRET_CONNECT,
    accounts: env.STRIPE_WEBHOOK_SECRET_ACCOUNTS,
  })[endpoint];

export const hasWebhookSecret = (endpoint: WebhookEndpoint) =>
  Boolean(secretOf(endpoint));

type RawObject = Record<string, unknown>;
const idOf = (value: unknown): string | null =>
  typeof value === 'string'
    ? value
    : typeof (value as RawObject | null)?.id === 'string'
      ? ((value as RawObject).id as string)
      : null;

/** 届いた通知を、署名を確かめてから «どれを取り直すか» に縮める。中身の値は使わない */
export function readWebhook(
  endpoint: WebhookEndpoint,
  rawBody: Buffer,
  signature: string,
): ProviderEvent {
  const secret = secretOf(endpoint);
  if (!secret) throw new WebhookSignatureError('NOT_CONFIGURED');
  let event: RawObject;
  try {
    // 新旧 2 つの形の通知は、署名の付け方が同じ
    new Stripe('sk_test_unused').webhooks.signature!.verifyHeader(
      rawBody,
      signature,
      secret,
      TOLERANCE_SECONDS,
    );
    event = JSON.parse(rawBody.toString('utf8')) as RawObject;
  } catch {
    // 本文も署名も、例外の文に載せない
    throw new WebhookSignatureError('INVALID');
  }
  const { id, type } = event;
  if (typeof id !== 'string' || typeof type !== 'string') {
    throw new WebhookSignatureError('INVALID');
  }
  const related = event.related_object as RawObject | undefined;
  return {
    id,
    type,
    accountId: idOf(event.account) ?? idOf(related),
    isLive: event.livemode === true,
    about: aboutOf(
      type,
      ((event.data as RawObject | undefined)?.object as RawObject) ?? related,
    ),
  };
}

function aboutOf(
  type: string,
  object: RawObject | undefined,
): ProviderEvent['about'] {
  const id = idOf(object);
  if (!object || !id) return { kind: 'other' };
  if (type.startsWith('v2.core.account') || type.startsWith('account.')) {
    return id.startsWith('acct_') ? { kind: 'account', id } : { kind: 'other' };
  }
  const intentId = idOf(object.payment_intent);
  if (type.startsWith('setup_intent.')) return { kind: 'setup', id };
  if (type.startsWith('payment_intent.')) return { kind: 'payment', id };
  if (type.startsWith('charge.dispute.')) {
    return intentId ? { kind: 'dispute', id, intentId } : { kind: 'other' };
  }
  // 返金・売上の通知は、もとの支払いを取り直せば分かる
  if (type.startsWith('charge.') || type.startsWith('refund.')) {
    return intentId ? { kind: 'payment', id: intentId } : { kind: 'other' };
  }
  if (type.startsWith('payment_method.')) return { kind: 'card', id };
  if (type.startsWith('invoice.') && id.startsWith('in_')) {
    return { kind: 'invoice', id };
  }
  return { kind: 'other' };
}
