import { generateKeyPairSync } from 'node:crypto';

/**
 * #2267 メールと SMS を «実際に送信する» 設定にする。API の読み込みより先に決まる必要があるため、
 * これを使うファイル（delivery.ts と試験のファイル）では、最初に import する。
 */
export const WEBHOOK_SECRET = `whsec_${Buffer.from('local-resend-webhook-secret').toString('base64')}`;
export const SIGNATURE_SECRET = 'local-vonage-signature-secret';
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });

Object.assign(process.env, {
  RESEND_API_KEY: 'local-resend-key',
  MESSAGE_EMAIL_FROM: 'notice@mail.example',
  RESEND_WEBHOOK_SECRET: WEBHOOK_SECRET,
  SMS_VONAGE_APPLICATION_ID: '00000000-0000-4000-8000-000000000000',
  SMS_VONAGE_PRIVATE_KEY_BASE64: Buffer.from(
    privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
  ).toString('base64'),
  SMS_VONAGE_FROM: 'NANITABEYO',
  SMS_VONAGE_SIGNATURE_SECRET: SIGNATURE_SECRET,
  // 許可していない宛先: +819099999999 と、example.com 以外のメール
  MESSAGE_ALLOWED_RECIPIENTS:
    '@example.com,+819000000000,+819011112222,+819011113333',
  GUEST_LINK_BASE_URL: 'https://nb.example',
});
