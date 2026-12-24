import { type ChildProcess, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { StripeBillingGateway } from '../../billing/gateway/stripe-billing.gateway';
import { InvoiceTotalMismatch } from '../../billing/gateway/billing-gateway';
import { GatewayRejectedError } from './payment-gateway';
import { StripeGateway } from './stripe.gateway';

/**
 * #2197 決済会社が公開している模擬サーバー（stripe-mock）に、実際の呼び出しを通す。
 * 項目名・型・道が API の仕様と違えば 400 / 404 になる。状態は持たないので、結果の意味はほかの試験で見る。
 * 実行ファイルの場所を STRIPE_MOCK_BIN で渡したときだけ動く。口座の新しい API（/v2）は模擬サーバーに無い。
 */
const BIN = process.env.STRIPE_MOCK_BIN;
const suite = BIN ? describe : describe.skip;

const freePort = () =>
  new Promise<number>((done) => {
    const probe = createServer();
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(port));
    });
  });

suite('決済会社の API の形', () => {
  let mock: ChildProcess;
  let payments: StripeGateway;
  let billing: StripeBillingGateway;

  beforeAll(async () => {
    const port = await freePort();
    mock = spawn(BIN!, ['-http-port', String(port)], { stdio: 'ignore' });
    for (let count = 0; count < 100; count++) {
      const isUp = await fetch(`http://127.0.0.1:${port}/`).then(
        () => true,
        () => false,
      );
      if (isUp) break;
      await new Promise((done) => setTimeout(done, 100));
    }
    const server = { host: '127.0.0.1', port, protocol: 'http' as const };
    payments = new StripeGateway('sk_test_mock', 'pk_test_mock', server);
    billing = new StripeBillingGateway('sk_test_mock', 'pk_test_mock', server);
  }, 30_000);
  afterAll(() => {
    mock.kill();
  });

  const accountId = 'acct_1test';
  const tags = { paymentId: 'pay', reservationId: 'res', storeId: 'store' };
  const money = { amountMinor: 1000, currency: 'JPY' };
  const key = (name: string) => ({ idempotencyKey: `test:${name}` });
  const payment = { accountId, kind: 'payment' as const, id: 'pi_1test' };

  it('カードの登録・取り直し・取り消し・取り外し', async () => {
    const setup = await payments.createSetup({
      accountId,
      tags,
      ...key('setup'),
    });
    expect(setup).toMatchObject({ kind: 'setup', amountMinor: 0 });
    const ref = { accountId, kind: 'setup' as const, id: setup.id };
    expect(await payments.retrieve(ref)).toMatchObject({ kind: 'setup' });
    expect(await payments.cancel(ref)).toMatchObject({ kind: 'setup' });
    await payments.detachCard({ accountId, paymentMethodId: 'pm_1test' });
  });

  it.each([true, false])(
    '客が画面で払う支払い（枠だけ: %s）',
    async (isManualCapture) => {
      const created = await payments.createPayment({
        accountId,
        tags,
        ...money,
        isManualCapture,
        ...key(`payment:${isManualCapture}`),
      });
      expect(created).toMatchObject({ kind: 'payment' });
    },
  );

  it('預かったカードへの請求・試し直し・確定・取り消し・返金', async () => {
    const charged = await payments.chargeSaved({
      accountId,
      tags,
      ...money,
      customerId: 'cus_1test',
      paymentMethodId: 'pm_1test',
      ...key('charge'),
    });
    expect(charged.kind).toBe('payment');
    const answers = [
      await payments.retryCharge({
        ...payment,
        paymentMethodId: 'pm_1test',
        ...key('retry'),
      }),
      await payments.capture({ ...payment, amountMinor: 500, ...key('take') }),
      await payments.cancel(payment),
      await payments.refund({
        ...payment,
        refundId: 'refund',
        amountMinor: 300,
        ...key('refund'),
      }),
    ];
    for (const answer of answers) expect(answer.kind).toBe('payment');
  });

  it('不審請求の取り直し', async () => {
    const dispute = await payments.retrieveDispute(accountId, 'dp_1test');
    expect(dispute.id).toBeTruthy();
    expect(Number.isInteger(dispute.amountMinor)).toBe(true);
  });

  it('店舗への請求: 宛先・カードの登録・請求書の発行・引き落とし', async () => {
    const customer = {
      organizationId: 'org',
      name: 'テスト商店',
      email: null,
    };
    const customerId = await billing.createCustomer(customer);
    expect(customerId).toMatch(/^cus_/);
    await billing.updateCustomer(customerId, customer);
    const setup = await billing.createCardSetup({ customerId, ...key('card') });
    expect(await billing.readCardSetup(setup.id)).toMatchObject({
      id: expect.stringMatching(/^seti_/),
    });
    await billing.setDefaultCard(customerId, 'pm_1test');

    // 模擬サーバーの請求書は中身が固定なので、合計はその値に合わせる
    const { totalMinor } = await billing.retrieveInvoice('in_1test');
    const lines = Array.from({ length: 130 }, (_, index) => ({
      name: `明細 ${index}`,
      amountMinor: index % 2 === 0 ? 100 : -100,
      taxRateBp: 1000,
      taxMinor: index % 2 === 0 ? 10 : -10,
    }));
    const input = {
      invoiceId: 'invoice',
      customerId,
      currency: 'JPY',
      issuer: {
        name: '発行者',
        address: '架空の住所',
        registrationNumber: 'T1234567890123',
      },
      note: '対象期間',
      lines,
      totalMinor,
    };
    const issued = await billing.issueInvoice(input);
    expect(issued.id).toMatch(/^in_/);
    await expect(
      billing.issueInvoice({ ...input, totalMinor: totalMinor + 1 }),
    ).rejects.toBeInstanceOf(InvoiceTotalMismatch);
    await billing.payInvoice(issued.id, 'test:pay');
  });

  it('仕様に無い値は 400 になる（この試験が形を見ていることの確かめ）', async () => {
    await expect(
      payments.createPayment({
        accountId,
        tags,
        amountMinor: 'abc' as unknown as number,
        currency: 'JPY',
        isManualCapture: false,
        ...key('bad'),
      }),
    ).rejects.toBeInstanceOf(GatewayRejectedError);
  });
});
