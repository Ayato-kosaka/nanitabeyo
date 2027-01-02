import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  GatewayAccountHiddenError,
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

  it('キャンセル料の請求は、作るときにはお金を動かさず、番号を指定して送る', async () => {
    const pay = 'POST /v1/payment_intents/pi_1/confirm';
    answers = {
      'POST /v1/payment_intents': { body: payment() },
      [pay]: { body: payment({ status: 'succeeded', amount_received: 2000 }) },
    };
    const created = await gateway.createCharge({
      accountId: 'acct_1',
      tags,
      idempotencyKey: 'create',
      amountMinor: 2000,
      currency: 'JPY',
      customerId: 'cus_1',
    });
    expect(created).toMatchObject({ id: 'pi_1', state: 'requires_card' });
    const paid = await gateway.chargeSaved({
      accountId: 'acct_1',
      kind: 'payment',
      id: created.id,
      paymentMethodId: 'pm_1',
      idempotencyKey: 'attempt:1',
    });
    expect(paid).toMatchObject({ state: 'succeeded', capturedMinor: 2000 });
    const [create, confirm] = calls;
    expect(create.body.get('customer')).toBe('cus_1');
    for (const name of ['confirm', 'off_session', 'payment_method']) {
      expect(create.body.has(name)).toBe(false);
    }
    expect(Object.fromEntries(confirm.body)).toMatchObject({
      payment_method: 'pm_1',
      off_session: 'true',
    });
    expect(calls.map((call) => call.headers['idempotency-key'])).toEqual([
      'create',
      'attempt:1',
    ]);
  });

  it('断られた請求は例外にせず、断られた理由の付いた «いまの姿» を返す', async () => {
    const declined = payment({
      last_payment_error: {
        code: 'card_declined',
        decline_code: 'insufficient_funds',
      },
    });
    answers = {
      'POST /v1/payment_intents/pi_1/confirm': {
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
      kind: 'payment',
      id: 'pi_1',
      paymentMethodId: 'pm_1',
      idempotencyKey: 'k',
    });
    expect(intent).toMatchObject({
      state: 'requires_card',
      failureCode: 'insufficient_funds',
    });
  });

  it('客に渡す前に、作ってある支払いへ本人認証を指定する。その間に終わっていたら、いまの姿を返す', async () => {
    const ref = { accountId: 'acct_1', kind: 'payment' as const, id: 'pi_1' };
    answers = { 'POST /v1/payment_intents/pi_1': { body: payment() } };
    expect(await gateway.requireAuthentication(ref)).toMatchObject({
      id: 'pi_1',
      clientSecret: 'pi_1_secret',
    });
    expect(
      calls[0].body.get('payment_method_options[card][request_three_d_secure]'),
    ).toBe('any');
    answers = {
      'POST /v1/payment_intents/pi_1': {
        status: 400,
        body: {
          error: {
            type: 'invalid_request_error',
            code: 'payment_intent_unexpected_state',
          },
        },
      },
      'GET /v1/payment_intents/pi_1': {
        body: payment({ status: 'succeeded' }),
      },
    };
    expect(await gateway.requireAuthentication(ref)).toMatchObject({
      state: 'succeeded',
    });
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

  it.each([
    [403, 'account_invalid'],
    [403, 'more_permissions_required'],
    [400, 'account_invalid'],
  ])(
    '口座が見えない（%i %s）のは «断られた» ではなく «結果が分からない»',
    async (status, code) => {
      failing(status, code);
      const error = await retrieve().catch((caught: Error) => caught);
      expect(error).toBeInstanceOf(GatewayAccountHiddenError);
      expect(error).toBeInstanceOf(GatewayUnavailableError);
      expect(error).not.toBeInstanceOf(GatewayRejectedError);
      expect(error).toMatchObject({ reason: code });
    },
  );

  it.each([
    [424, 'external_dependency_failed'],
    [400, 'rate_limit'],
    [429, 'rate_limit'],
    [401, 'api_key_expired'],
  ])(
    '外部の失敗・回数の制限・当社の認証の誤り（%i %s）は、«断られた» でも «口座が見えない» でもなく、あとでもう一度',
    async (status, code) => {
      failing(status, code);
      answers['POST /v1/payment_methods/pm_1/detach'] =
        answers['GET /v1/payment_intents/pi_1'];
      const calls = [
        retrieve(),
        gateway.detachCard({ accountId: 'acct_1', paymentMethodId: 'pm_1' }),
      ];
      for (const call of calls) {
        const error = await (call as Promise<unknown>).catch(
          (caught: Error) => caught,
        );
        expect(error).toBeInstanceOf(GatewayUnavailableError);
        expect(error).not.toBeInstanceOf(GatewayAccountHiddenError);
        expect(error).toMatchObject({ reason: code });
      }
    },
  );

  it('接続の切れた口座の照会は、これまでどおり «切れている» と答える', async () => {
    answers = {
      'GET /v2/core/accounts/acct_1': {
        status: 403,
        body: { error: { code: 'account_invalid', message: 'revoked' } },
      },
    };
    expect(await gateway.retrieveAccount('acct_1')).toMatchObject({
      state: 'disconnected',
      canCharge: false,
    });
  });
});
