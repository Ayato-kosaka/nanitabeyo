import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { remoteConfigSchema } from '../../../../shared/remoteConfig/remoteConfig.schema';
import { runDb } from './db';

/**
 * API が import された瞬間に読む環境変数を、その前に決める（結合テストと手元の起動の両方が使う）。
 *
 * 【設計】実在の .env は読まない。手元に開発環境の接続先があっても、テストがそこへ書かないように、
 * DB と鍵は必ずここの値で上書きする。
 */
export const TEST_JWT_SECRET = 'local-business-jwt-secret-not-a-real-key';
export const databaseName = (): string =>
  process.env.NB_LOCAL_DB ??
  `nb_it_${process.ppid}_${process.env.JEST_WORKER_ID ?? '0'}`;

const FIXED: Readonly<Record<string, string>> = {
  API_NODE_ENV: 'test',
  API_COMMIT_ID: 'local',
  DATABASE_URL: runDb('url', databaseName()),
  DB_SCHEMA: process.env.DB_SCHEMA ?? 'dev',
  SUPABASE_JWT_SECRET: TEST_JWT_SECRET,
  SUPABASE_URL: '',
  SUPABASE_JWT_ISSUER: '',
  BUSINESS_TOKEN_SECRET: 'local-business-token-secret-not-a-real-key',
  BUSINESS_CORS_ORIGIN:
    process.env.BUSINESS_CORS_ORIGIN ??
    'http://localhost:5280,http://127.0.0.1:5280',
  BUSINESS_WEB_BASE_URL:
    process.env.BUSINESS_WEB_BASE_URL ?? 'http://localhost:5280',
  MCP_PUBLIC_URL:
    process.env.MCP_PUBLIC_URL ??
    `http://localhost:${process.env.PORT ?? 3310}`,
  BOOKING_OUTBOX_DISPATCH: 'inline',
  // 模擬の POS（mock-pos）と、試験の受け口へ通知を届ける
  PARTNER_WEBHOOK_ALLOW_LOCAL: 'true',
  BOOKING_MEMO_TRANSCRIBER: 'sample',
  STATIC_MASTER_LOCAL_DIR: writeStaticMaster(),
  // API を立て直しても、上げた写真が消えないように、DB の名前で決まる場所に置く
  BUSINESS_MEDIA_LOCAL_DIR: join(tmpdir(), `${databaseName()}-media`),
  BUSINESS_MEDIA_BASE_URL: `http://localhost:${process.env.PORT ?? 3310}/v1/store-media`,
  CORS_ORIGIN: 'http://localhost:8081',
  // 後から行う処理（画像の縮小など）を自分で受ける。テストはポートを決めないので、届かない
  CLOUD_RUN_URL: `http://localhost${process.env.PORT ? `:${process.env.PORT}` : ''}`,
  // 通知は、送信サービスの鍵がある環境でも、必ず練習用の送信にする（実際の送信の試験は delivery-env.ts）
  RESEND_API_KEY: '',
  MESSAGE_EMAIL_FROM: '',
  RESEND_WEBHOOK_SECRET: '',
  SMS_VONAGE_APPLICATION_ID: '',
  SMS_VONAGE_PRIVATE_KEY_BASE64: '',
  SMS_VONAGE_FROM: '',
  SMS_VONAGE_SIGNATURE_SECRET: '',
  MESSAGE_ALLOWED_RECIPIENTS: '',
  GUEST_LINK_BASE_URL: '',
  // 外へは 1 つも出さない。使われたら必ず失敗する値にしておく
  GOOGLE_PLACE_API_KEY: 'unused',
  GOOGLE_API_KEY: 'unused',
  GOOGLE_API_ORIGIN: process.env.GOOGLE_API_ORIGIN ?? 'http://google.invalid',
  GOOGLE_SEARCH_ENGINE_ID: 'unused',
  CLAUDE_API_KEY: 'unused',
  GCP_PROJECT: 'unused',
  GCS_BUCKET_NAME: 'unused',
  GCS_BUCKET_PUBLIC_NAME: 'unused',
  GCS_STATIC_MASTER_DIR_PATH: 'unused',
  GCS_DEV_SERVICE_ACCOUNT_BASE64: Buffer.from('{}').toString('base64'),
  TASKS_LOCATION: 'unused',
  TASKS_INVOKER_SA: 'unused@example.com',
  TRANSCODER_LOCATION: 'unused',
  TRANSCODER_PUBSUB_TOPIC: 'unused',
  PUBSUB_PUSH_SA: 'unused@example.com',
  CDN_HOST: 'cdn.invalid',
  CDN_PUBLIC_HOST: 'cdn-public.invalid',
  CDN_KEY_NAME: 'unused',
  CDN_KEY_SECRET_B64: Buffer.from('unused').toString('base64'),
};
for (const [key, value] of Object.entries(FIXED)) {
  if (value === '') delete process.env[key];
  else process.env[key] = value;
}

/** Remote Config の代わり。必須の鍵が増えても、ここを直さずに動くように定義から作る */
function writeStaticMaster(): string {
  const directory = mkdtempSync(join(tmpdir(), 'nb-static-master-'));
  const chosen: Record<string, string> = {
    is_maintenance: 'false',
    minimum_supported_version: '0.0.0',
  };
  const config = Object.entries(remoteConfigSchema.shape).flatMap(
    ([key, type]) =>
      type.isOptional()
        ? []
        : [{ key, value: chosen[key] ?? ('options' in type ? 'error' : '0') }],
  );
  writeFileSync(
    join(directory, 'config.json'),
    JSON.stringify({ data: config }),
  );
  return directory;
}
