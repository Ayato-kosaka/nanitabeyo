import { Logger } from '@nestjs/common';
import type { OutgoingMessage } from '../message-sender';
import { MessageRefused, PracticeSender } from '../message-sender';
import {
  DeliveryConfig,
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
  it('本番以外で何も設定していなければ、不足ではなく «送信サービスを使わない環境» とみなす', () => {
    const local = { ...common, API_NODE_ENV: 'development' } as const;
    expect(readDeliveryConfig(local)).toEqual({
      email: null,
      allowed: [],
      problems: [],
      isProduction: false,
    });
  });

  it('#2267 本番で何も設定していなければ、不足として記録し、お試しの送信とは表示しない', () => {
    const { email: account, problems } = readDeliveryConfig(common);
    expect(account).toBeNull();
    expect(problems).toEqual(Object.keys(email));
    const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    Object.assign(
      new DeliveryConfig(),
      readDeliveryConfig(common),
    ).onModuleInit();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('RESEND_API_KEY'));
    log.mockRestore();
  });

  it('必要な変数がすべてそろったときに有効になる', () => {
    const { email: account, problems } = readDeliveryConfig({
      ...common,
      ...email,
    });
    expect(account?.from).toBe('notice@mail.example');
    expect(problems).toEqual([]);
  });

  it('不足と形の誤りは、変数の名前で分かる。実際の送信を行わない', () => {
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

  it('設定が無い開発環境と、許可した宛先の無い開発環境では、練習用の送信をそのまま使う', () => {
    const none = { ...common, API_NODE_ENV: 'development' } as const;
    expect(chooseSender(asConfig(none), practice)).toBe(practice);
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
    expect(sender.isPracticeFor(false)).toBe(false);
    expect(sender.isPracticeTo('me@ours.example', false)).toBe(false);
    expect(sender.isPracticeTo('me@other.example', false)).toBe(true);
    const send = jest.spyOn(practice, 'send');
    const message = {
      channel: 'email',
      to: 'me@other.example',
    } as OutgoingMessage;
    const { providerId } = await sender.send(message);
    expect(send).toHaveBeenCalledWith(message);
    expect(providerId).toMatch(/^practice-/);
  });

  it.each([
    ['設定が無い', common, 'not_configured'],
    [
      '宛先を制限している',
      { ...common, ...email, MESSAGE_ALLOWED_RECIPIENTS: '@ours.example' },
      'recipient_not_allowed',
    ],
  ])(
    '#2267 本番で%sために送信できない通知は、送信済みにせずに断る。練習用の店舗はお試しの送信にする',
    async (_, source, cause) => {
      const sender = chooseSender(asConfig(source), practice);
      const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      const message = {
        id: 'message-1',
        channel: 'email',
        to: 'me@other.example',
        isDemo: false,
      } as OutgoingMessage;
      expect(sender.isPracticeTo(message.to, false)).toBe(false);
      await expect(sender.send(message)).rejects.toEqual(
        new MessageRefused('provider_refused'),
      );
      // 原因は分かるが、宛先はログに残さない
      expect(log).toHaveBeenCalledWith(
        `MESSAGE_NOT_SENT ${message.id} ${cause}`,
      );
      log.mockRestore();
      const { providerId } = await sender.send({ ...message, isDemo: true });
      expect(providerId).toMatch(/^practice-/);
    },
  );
});
