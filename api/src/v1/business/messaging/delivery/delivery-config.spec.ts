import type { OutgoingMessage } from '../message-sender';
import { PracticeSender } from '../message-sender';
import {
  type DeliveryConfig,
  isAllowedRecipient,
  readDeliveryConfig,
} from './delivery-config';
import { chooseSender, RoutedSender } from './routed-sender';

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
const asConfig = (source: Parameters<typeof readDeliveryConfig>[0]) =>
  readDeliveryConfig(source) as unknown as DeliveryConfig;

describe('readDeliveryConfig', () => {
  it('何も設定していなければ、不足ではなく «契約していない» とみなす', () => {
    expect(readDeliveryConfig(common)).toEqual({
      email: null,
      allowed: null,
      problems: [],
    });
  });

  it('必要な変数がすべてそろったときに有効になる', () => {
    const { email: account, problems } = readDeliveryConfig({
      ...common,
      ...email,
    });
    expect(account?.from).toBe('notice@mail.example');
    expect(problems).toEqual([]);
  });

  it('不足と形の誤りは、変数の名前で分かる。練習用のままになる', () => {
    const { email: account, problems } = readDeliveryConfig({
      ...common,
      ...email,
      CLOUD_RUN_URL: undefined,
      RESEND_WEBHOOK_SECRET: 'wrong',
    });
    expect(account).toBeNull();
    expect(problems).toEqual(['RESEND_WEBHOOK_SECRET', 'CLOUD_RUN_URL']);
  });

  it('本番以外では、許可した宛先が無い限りどこにも送信しない', () => {
    const dev = { ...common, ...email, API_NODE_ENV: 'development' } as const;
    expect(readDeliveryConfig(dev).allowed).toEqual([]);
    const { allowed } = readDeliveryConfig({
      ...dev,
      MESSAGE_ALLOWED_RECIPIENTS: 'Me@Team.example, @ours.example ,',
    });
    expect(allowed).toEqual(['me@team.example', '@ours.example']);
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
  ])('%s → %s', (to, expected) => {
    const allowed = ['me@team.example', '@ours.example'];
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

  it('許可した宛先だけを実際の送信にし、ほかは練習用の送信に渡す', async () => {
    const sender = chooseSender(
      asConfig({
        ...common,
        ...email,
        API_NODE_ENV: 'development',
        MESSAGE_ALLOWED_RECIPIENTS: '@ours.example',
      }),
      practice,
    );
    expect(sender).toBeInstanceOf(RoutedSender);
    expect(sender.isPractice).toBe(false);
    expect(sender.isPracticeTo('me@ours.example')).toBe(false);
    expect(sender.isPracticeTo('me@other.example')).toBe(true);
    const send = jest.spyOn(practice, 'send');
    const message = {
      channel: 'email',
      to: 'me@other.example',
    } as OutgoingMessage;
    const { providerId } = await sender.send(message);
    expect(send).toHaveBeenCalledWith(message);
    expect(providerId).toMatch(/^practice-/);
  });
});
