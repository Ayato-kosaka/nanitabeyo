import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  GatewayRejectedError,
  GatewayUnavailableError,
} from './payment-gateway';
import { StripeGateway } from './stripe.gateway';

type Call = {
  method: string;
  path: string;
  headers: IncomingHttpHeaders;
  body: URLSearchParams;
};
type Answer = { status?: number; body: object };

/** 相手の代わりに手元で答える。SDK が実際に送った中身を見る */
const calls: Call[] = [];
let answers: Record<string, Answer> = {};
let server: Server;
let gateway: StripeGateway;
beforeAll(async () => {
  server = createServer((request, response) => {
    let text = '';
    request.on('data', (chunk) => (text += String(chunk)));
    request.on('end', () => {
      const path = request.url!.split('?')[0];
      const key = `${request.method} ${path}`;
      calls.push({
        method: request.method!,
        path,
        headers: request.headers,
        body: new URLSearchParams(text),
      });
      const answer = answers[key] ?? { status: 404, body: { error: {} } };
      response.writeHead(answer.status ?? 200, {
        'content-type': 'application/json',
        'stripe-should-retry': 'false',
      });
      response.end(JSON.stringify(answer.body));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  gateway = new StripeGateway('sk_test_unused', 'pk_test_unused', {
    host: '127.0.0.1',
    port: (server.address() as AddressInfo).port,
    protocol: 'http',
  });
});
beforeEach(() => {
  calls.length = 0;
  answers = {};
});
afterAll(() => new Promise((done) => server.close(done)));

const tags = { paymentId: 'pay-1', reservationId: 'res-1', storeId: 'store-1' };
const payment = (extra: object = {}) => ({
  id: 'pi_1',
  object: 'payment_intent',
  status: 'requires_payment_method',
  amount: 2000,
  amount_received: 0,
  client_secret: 'pi_1_secret',
  metadata: { payment_id: 'pay-1' },
  ...extra,
});

describe('決済会社へ送る中身', () => {
  it('カードの登録は店の口座に立て、鍵と «こちらの番号» だけを付ける', async () => {
    answers = {
      'POST /v1/customers': { body: { id: 'cus_1', object: 'customer' } },
      'POST /v1/setup_intents': {
        body: {
          id: 'seti_1',
          object: 'setup_intent',
          status: 'requires_payment_method',
          client_secret: 'seti_1_secret',
          customer: 'cus_1',
          metadata: { payment_id: 'pay-1' },
        },
      },
    };
    const intent = await gateway.createSetup({
      accountId: 'acct_1',
      tags,
      idempotencyKey: 'pay_1:create',
    });
    expect(intent).toMatchObject({
      kind: 'setup',
      state: 'requires_card',
      paymentId: 'pay-1',
      customerId: 'cus_1',
    });
    expect(calls.map((call) => call.headers['stripe-account'])).toEqual([
      'acct_1',
      'acct_1',
    ]);
    expect(calls.map((call) => call.headers['idempotency-key'])).toEqual([
      'pay_1:create:customer',
      'pay_1:create',
    ]);
    expect(Object.fromEntries(calls[0].body)).toEqual({
      'metadata[payment_id]': 'pay-1',
      'metadata[reservation_id]': 'res-1',
      'metadata[store_id]': 'store-1',
    });
    expect(calls[1].body.get('usage')).toBe('off_session');
  });

  it('前払いは枠だけを押さえ、当社の手数料を取らない', async () => {
    answers = { 'POST /v1/payment_intents': { body: payment() } };
    await gateway.createPayment({
      accountId: 'acct_1',
      tags,
      idempotencyKey: 'k',
      amountMinor: 2000,
      currency: 'JPY',
      isManualCapture: true,
    });
    const [{ body }] = calls;
    expect(body.get('capture_method')).toBe('manual');
    expect(body.get('amount')).toBe('2000');
    expect(body.get('currency')).toBe('jpy');
    expect([...body.keys()].filter((key) => /fee|transfer/.test(key))).toEqual(
      [],
    );
  });

  it('断られた請求は例外にせず、断られた理由の付いた «いまの姿» を返す', async () => {
    const declined = payment({
      last_payment_error: {
        code: 'card_declined',
        decline_code: 'insufficient_funds',
      },
    });
    answers = {
      'POST /v1/payment_intents': {
        status: 402,
        body: {
          error: {
            type: 'card_error',
            code: 'card_declined',
            message: 'Your card has insufficient funds.',
            payment_intent: declined,
          },
        },
      },
      'GET /v1/payment_intents/pi_1': { body: declined },
    };
    const intent = await gateway.chargeSaved({
      accountId: 'acct_1',
      tags,
      idempotencyKey: 'k',
      amountMinor: 2000,
      currency: 'JPY',
      customerId: 'cus_1',
      paymentMethodId: 'pm_1',
    });
    expect(intent).toMatchObject({
      state: 'requires_card',
      failureCode: 'insufficient_funds',
    });
    expect(calls[0].body.get('off_session')).toBe('true');
  });

  it('押さえた枠の期限・受け取った額・返した額を読む', async () => {
    answers = {
      'GET /v1/payment_intents/pi_1': {
        body: payment({
          status: 'requires_capture',
          latest_charge: {
            id: 'ch_1',
            amount_refunded: 300,
            payment_method_details: {
              card: { brand: 'amex', last4: '0005', capture_before: 1_800_000 },
            },
            refunds: {
              data: [
                { id: 're_1', amount: 300, status: 'succeeded', metadata: {} },
              ],
            },
          },
        }),
      },
    };
    expect(
      await gateway.retrieve({
        accountId: 'acct_1',
        kind: 'payment',
        id: 'pi_1',
      }),
    ).toMatchObject({
      state: 'authorized',
      captureBeforeMs: 1_800_000_000,
      card: { brand: 'amex', last4: '0005' },
      refundedMinor: 300,
      refunds: [{ id: 're_1', refundId: null, status: 'succeeded' }],
    });
  });
});

describe('失敗の分け方', () => {
  const retrieve = () =>
    gateway.retrieve({ accountId: 'acct_1', kind: 'payment', id: 'pi_1' });
  const failing = (status: number, code: string) => {
    answers = {
      'GET /v1/payment_intents/pi_1': {
        status,
        body: {
          error: { type: 'api_error', code, message: 'taro@example.com' },
        },
      },
    };
  };

  it('相手の不調は «あとでもう一度»、設定の誤りは «直らない»。文は残さない', async () => {
    failing(503, 'api_down');
    const down = await retrieve().catch((error: Error) => error);
    expect(down).toBeInstanceOf(GatewayUnavailableError);
    failing(400, 'parameter_invalid');
    const wrong = await retrieve().catch((error: Error) => error);
    expect(wrong).toBeInstanceOf(GatewayRejectedError);
    for (const error of [down, wrong]) {
      expect(String(error)).not.toContain('@');
    }
  });
});
