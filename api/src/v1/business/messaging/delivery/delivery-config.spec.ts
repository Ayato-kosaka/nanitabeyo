import { generateKeyPairSync } from 'node:crypto';
import type { OutgoingMessage } from '../message-sender';
import { PracticeSender } from '../message-sender';
import {
  type DeliveryConfig,
  isAllowedRecipient,
  readDeliveryConfig,
} from './delivery-config';
import { chooseSender, RoutedSender } from './routed-sender';

const privateKey = Buffer.from(
  generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  }) as string,
).toString('base64');
const common = {
  API_NODE_ENV: 'production',
  BUSINESS_WEB_BASE_URL: 'https://store.example',
  CLOUD_RUN_URL: 'https://api.example',
} as const;
const email = {
  RESEND_API_KEY: 'key',
  MESSAGE_EMAIL_FROM: 'notice@mail.example',
  RESEND_WEBHOOK_SECRET: `whsec_${'a'.repeat(32)}`,
};
const sms = {
  SMS_VONAGE_APPLICATION_ID: '00000000-0000-4000-8000-000000000000',
  SMS_VONAGE_PRIVATE_KEY_BASE64: privateKey,
  SMS_VONAGE_FROM: '+819000000000',
  SMS_VONAGE_SIGNATURE_SECRET: 's'.repeat(32),
};
const asConfig = (source: Parameters<typeof readDeliveryConfig>[0]) =>
  readDeliveryConfig(source) as unknown as DeliveryConfig;

describe('readDeliveryConfig', () => {
  it('何も設定していなければ、不足ではなく «契約していない» とみなす', () => {
    expect(readDeliveryConfig(common)).toEqual({
      email: null,
      sms: null,
      allowed: null,
      problems: {},
    });
  });

  it('メールだけ・SMS だけでも有効になる', () => {
    const onlyEmail = readDeliveryConfig({ ...common, ...email });
    expect(onlyEmail.email?.from).toBe('notice@mail.example');
    expect(onlyEmail.sms).toBeNull();
    const onlySms = readDeliveryConfig({ ...common, ...sms });
    expect(onlySms.email).toBeNull();
    expect(onlySms.sms).toMatchObject({
      from: '819000000000',
      webhookUrl: 'https://api.example/v1/webhooks/messages/vonage',
    });
    expect([onlyEmail.problems, onlySms.problems]).toEqual([{}, {}]);
  });

  it('不足と形の誤りは、変数の名前で分かる。その経路だけが練習用のままになる', () => {
    const { email: account, problems } = readDeliveryConfig({
      ...common,
      ...email,
      ...sms,
      CLOUD_RUN_URL: undefined,
      RESEND_WEBHOOK_SECRET: 'wrong',
      SMS_VONAGE_PRIVATE_KEY_BASE64: 'wrong',
    });
    expect(account).toBeNull();
    expect(problems).toEqual({
      email: ['RESEND_WEBHOOK_SECRET', 'CLOUD_RUN_URL'],
      sms: ['SMS_VONAGE_PRIVATE_KEY_BASE64', 'CLOUD_RUN_URL'],
    });
  });

  it('本番以外では、許可した宛先が無い限りどこにも送信しない', () => {
    const dev = { ...common, ...email, API_NODE_ENV: 'development' } as const;
    expect(readDeliveryConfig(dev).allowed).toEqual([]);
    const { allowed } = readDeliveryConfig({
      ...dev,
      MESSAGE_ALLOWED_RECIPIENTS:
        'Me@Team.example, @ours.example ,+819000000000',
    });
    expect(allowed).toEqual([
      'me@team.example',
      '@ours.example',
      '+819000000000',
    ]);
  });
});

describe('isAllowedRecipient', () => {
  it.each([
    ['me@team.example', true],
    ['ME@team.example', true],
    ['you@team.example', false],
    ['anyone@ours.example', true],
    // ドメインの末尾だけが一致する、別のドメイン
    ['anyone@not-ours.example', false],
    ['anyone@ours.example.net', false],
    ['+819000000000', true],
    ['+819000000001', false],
  ])('%s → %s', (to, expected) => {
    const allowed = ['me@team.example', '@ours.example', '+819000000000'];
    expect(isAllowedRecipient(allowed, to)).toBe(expected);
    expect(isAllowedRecipient(null, to)).toBe(true);
    expect(isAllowedRecipient([], to)).toBe(false);
  });
});

describe('chooseSender', () => {
  const practice = new PracticeSender();

  it('設定が無い環境と、許可した宛先の無い開発環境では、練習用の送信をそのまま使う', () => {
    expect(chooseSender(asConfig(common), practice)).toBe(practice);
    const dev = { ...common, ...email, API_NODE_ENV: 'development' } as const;
    expect(chooseSender(asConfig(dev), practice)).toBe(practice);
  });

  it('有効な経路だけを実際の送信にし、ほかは練習用の送信に渡す', async () => {
    const sender = chooseSender(asConfig({ ...common, ...email }), practice);
    expect(sender).toBeInstanceOf(RoutedSender);
    expect(sender.practiceChannels).toEqual(['sms']);
    expect([sender.isPractice, sender.preferredChannel]).toEqual([
      false,
      'email',
    ]);
    const send = jest.spyOn(practice, 'send');
    const message = { channel: 'sms', to: '+819000000000' } as OutgoingMessage;
    const { providerId } = await sender.send(message);
    expect(send).toHaveBeenCalledWith(message);
    expect(providerId).toMatch(/^practice-/);
    const onlySms = chooseSender(asConfig({ ...common, ...sms }), practice);
    expect(onlySms.preferredChannel).toBe('sms');
  });
});
