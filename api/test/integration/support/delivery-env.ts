/**
 * #2267 メールを «実際に送信する» 設定にする。API の読み込みより先に決まる必要があるため、
 * これを使うファイル（delivery.ts と試験のファイル）では、最初に import する。
 */
export const WEBHOOK_SECRET = `whsec_${Buffer.from('local-resend-webhook-secret').toString('base64')}`;

Object.assign(process.env, {
  RESEND_API_KEY: 'local-resend-key',
  MESSAGE_EMAIL_FROM: 'notice@mail.example',
  RESEND_WEBHOOK_SECRET: WEBHOOK_SECRET,
  // example.com 以外の宛先は許可しない
  MESSAGE_ALLOWED_RECIPIENTS: '@example.com',
  GUEST_LINK_BASE_URL: 'https://nb.example',
});
