import * as dotenv from 'dotenv';
import { z } from 'zod';
import { parseCorsOrigins } from './cors-origin';

// .env ファイルから環境変数を読み込む
dotenv.config();

/**
 * 環境変数のスキーマ定義。
 * すべての必須変数を型安全に定義し、起動時にチェックできるようにする。
 */
const envSchema = z.object({
  API_COMMIT_ID: z.string(),
  API_NODE_ENV: z.string(),
  // カンマ区切りで複数オリジンを許可する（例: "https://app.example.com,http://localhost:4173"）
  // 単一値もそのまま 1 要素の配列になるため後方互換
  // `*` を含む項目は RegExp へ展開される（Firebase Hosting の preview チャンネルのように
  // URL の一部が毎回変わる配信先を許可するため）。詳細は cors-origin.ts を参照。
  CORS_ORIGIN: z.string().transform(parseCorsOrigins),
  DATABASE_URL: z.string(),
  DB_SCHEMA: z.string(),
  // #904 【設計】Prisma 7 driver adapterではPool設定をDATABASE_URLではなくpg.Poolへ渡す
  //
  // #1629 【設計】**既定を 1 から 5 へ上げた。** 1 だと API インスタンス全体で
  // «同時に走れる DB クエリが 1 本» になる。
  //
  // オーナー実機（2026-08-29）で「この範囲で再検索」が 40 秒かかった件の真因がこれだった。
  // 「お店を選ぶ」画面は地図を動かすたびに近傍検索を投げ（400ms デバウンス）、
  // ボタンで保存済み検索も投げる。実ログでは 30 秒間に SearchRestaurants が 7 本走っており、
  // **SQL 自体は実座標でも 28〜32 ms** なのに、1 本の接続に並んだ結果
  // app_ms が 41〜42 秒まで膨らんでいた（同時刻の全リクエストが一斉に終わるのが特徴）。
  //
  // ⚠️ **クライアントの `AbortController` はサーバのクエリを止めない。**
  //    Node/Nest は切断を検知して Prisma のクエリを中断しないので、
  //    ユーザーが諦めたリクエストも接続を占有し続ける。だから «投げる数を減らす» 側
  //    （select-restaurant.tsx の表示域チェック）と両輪で直す必要がある。
  //
  // 戻し方: この既定値を 1 に戻すか、環境変数 DB_POOL_MAX=1 を与える。
  // 上限を 10 にしているのは Cloud Run のインスタンス数 × プール数が
  // Supabase の接続上限を超えないようにするため（上限そのものは変えていない）。
  DB_POOL_MAX: z.coerce.number().int().min(1).max(10).default(5),
  DB_POOL_CONNECTION_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(60_000)
    .default(60_000),
  DB_POOL_IDLE_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(1_000)
    .max(300_000)
    .default(300_000),
  DB_POOL_MAX_LIFETIME_SECONDS: z.coerce
    .number()
    .int()
    .min(0)
    .max(3_600)
    .default(0),
  SUPABASE_JWT_SECRET: z.string(),
  GOOGLE_PLACE_API_KEY: z.string(),
  GCS_BUCKET_NAME: z.string(),
  GCS_BUCKET_PUBLIC_NAME: z.string(),
  GCS_STATIC_MASTER_DIR_PATH: z.string(),
  CLAUDE_API_KEY: z.string(),
  GOOGLE_API_KEY: z.string(),
  GOOGLE_SEARCH_ENGINE_ID: z.string(),
  GCP_PROJECT: z.string(),
  TASKS_LOCATION: z.string(),
  TRANSCODER_LOCATION: z.string(),
  TRANSCODER_PUBSUB_TOPIC: z.string(),
  CLOUD_RUN_URL: z.string(),
  TASKS_INVOKER_SA: z.string(),
  PUBSUB_PUSH_SA: z.string(),
  GCS_DEV_SERVICE_ACCOUNT_BASE64: z.string().optional(),
  LOG_BATCH_MAX: z.string().transform(Number).default('200'),
  LOG_SPILL_THRESHOLD: z.string().transform(Number).default('500'),
  PRISMA_OPEN_BASE_MS: z
    .string()
    .default('5000')
    .transform((v) => Number(v)),
  // DB が戻ってから書き込みを再開するまでの、最も長い待ち時間になる
  PRISMA_OPEN_CAP_MS: z
    .string()
    .default('15000')
    .transform((v) => Number(v)),
  PRISMA_MAX_RETRIES: z
    .string()
    .default('3')
    .transform((v) => Number(v)),
  PRISMA_TX_MAX_WAIT: z
    .string()
    .default('60000')
    .transform((v) => Number(v)),
  PRISMA_TX_TIMEOUT: z
    .string()
    .default('60000')
    .transform((v) => Number(v)),
  GITHUB_TOKEN: z.string().optional(),
  GITHUB_REPO_OWNER: z.string().default('Ayato-kosaka'),
  GITHUB_REPO_NAME: z.string().default('nanitabeyo'),
  DEV_AUTH_IS_ANONYMOUS: z
    .string()
    .default('false')
    .transform((v) => v === 'true'),
  CDN_HOST: z.string(),
  CDN_KEY_NAME: z.string(),
  CDN_KEY_SECRET_B64: z.string(),
  CDN_SIGNED_COOKIE_TTL_SECONDS: z
    .string()
    .default('600')
    .transform((v) => Number(v)),
  CDN_PUBLIC_HOST: z.string(),
  /**
   * #721 共有リンク（`/s/:token`）の絶対 URL を組み立てるための Web の配信元。
   *
   * ⚠️ **development / staging では必ず上書きすること。** 既定のままだと、開発環境で
   * 作った共有リンクが本番ドメインを指す（開いても対象が存在しない）。
   * 必須にしない（default を置く）のは、未設定で API が起動不能になる方が害が大きいため。
   * app 側の `EXPO_PUBLIC_WEB_BASE_URL` と同じ値を入れる。
   */
  WEB_BASE_URL: z.string().url().default('https://app.nanitabeyo.net'),
  /**
   * #1511 アカウント削除で Supabase Auth のユーザーを **物理削除**するために使う。
   *
   * `SUPABASE_URL` はプロジェクトの API エンドポイント（例: https://xxxx.supabase.co）、
   * `SUPABASE_SERVICE_ROLE_KEY` は admin API（`/auth/v1/admin/users/:id`）を呼べる鍵。
   *
   * `SUPABASE_URL` は、ログイン用トークンの公開鍵（JWKS）を取る先にも使う（core/auth/supabase-keys.ts）。
   *
   * ⚠️ **optional にしてある。** service_role 鍵を Cloud Run へ持たせるのは権限の拡大であり、
   * オーナーの承認を得てから配線する（#1511 のリーダー判断で保留になっている 2 点のうちの 1 つ）。
   * 未設定でも API 全体が起動不能にならないようにし、
   * 「アカウント削除だけが 503 になる」形で失敗を局所化する（supabase-admin.service.ts 参照）。
   */
  SUPABASE_URL: z.string().url().optional(),
  SUPABASE_SERVICE_ROLE_KEY: z.string().optional(),
  /**
   * #843 Google Maps Embed API 用のキー（`GOOGLE_PLACE_API_KEY` とは別物）。
   *
   * Maps Embed API は無料・呼び出し上限なしの SKU で、`GET /v1/maps/embed` が
   * 返す HTML の iframe src にだけ使う（レスポンス JSON やログには絶対に載せない）。
   *
   * ⚠️ **optional にしてある。** オーナーが GCP 側で Maps Embed API を有効化し、
   * このキーを発行・設定するまでは値が無い。未設定でも API 全体は起動でき、
   * `/v1/maps/embed` だけが 503 を返す（クライアントは既存の「Google マップで開く」
   * 外部遷移へ縮退する）。
   */
  GOOGLE_MAPS_EMBED_API_KEY: z.string().optional(),
  /**
   * #2194 ログイン用トークンの発行者（`iss`）。カンマ区切りで複数。未設定なら
   * `SUPABASE_URL` + `/auth/v1`。独自ドメインへ移す間だけ、両方を並べて許す。
   *
   * 公開鍵（JWKS）はここの 1 つめから取る。どちらも無い環境では ES256 のトークンを受けない。
   */
  SUPABASE_JWT_ISSUER: z.string().optional(),
  /**
   * #2194 店向けの «共用端末で PIN を入れた人» の短い鍵と、PIN のハッシュに使う秘密。
   *
   * ⚠️ `SUPABASE_JWT_SECRET` を流用しない。ログインの鍵を ES256 へ切り替えたあとに外せなくなる。
   * 未設定の環境では PIN の口だけが 503 を返す。
   */
  BUSINESS_TOKEN_SECRET: z.string().min(32).optional(),
  /** #2194 店向けの画面のオリジン（書き方は CORS_ORIGIN と同じ）。未設定なら足さない */
  BUSINESS_CORS_ORIGIN: z.string().default('').transform(parseCorsOrigins),
  /**
   * #2194 `booking.outbox` を誰が送るか。
   * `inline` = API がコミット直後に自分で送る（手元・テスト） / `cloud_tasks` = Cloud Tasks に起こしてもらう /
   * `off` = 積むだけ（見回りの口 `/internal/booking/outbox/drain` が拾う）
   */
  BOOKING_OUTBOX_DISPATCH: z
    .enum(['inline', 'cloud_tasks', 'off'])
    .default('off'),
  /**
   * #2194 相手の IP を読むとき、`X-Forwarded-For` の右から何番目か（= 手前にある自分たちの中継の数）。
   * Cloud Run に直接つながる形なら 1。ロードバランサーを前に置いたら 2 にする。
   */
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(1).max(5).default(1),
  /**
   * #2194 静的マスターと Remote Config を GCS ではなく手元の JSON から読む（手元の起動・結合テスト用）。
   * 本番では効かない。
   */
  STATIC_MASTER_LOCAL_DIR: z.string().optional(),
  /**
   * #2194 設定値・権限・プロンプトをどこから読むか。`database` = DB の表 / `gcs` = 公開の JSON（移行前の形）。
   * 既定が `gcs` なのは、表へ取り込む前の環境で空の表を読みに行かないため。困ったときも `gcs` に戻すだけでよい。
   */
  STATIC_MASTER_SOURCE: z.enum(['database', 'gcs']).default('gcs'),
  /**
   * #2194 DB の config を書き出す先（公開用バケットの中のフォルダ）。配布済みのアプリが CDN から読む。
   * 未設定なら書き出さない。環境ごとに別のフォルダにする。
   */
  STATIC_MASTER_PUBLISH_DIR_PATH: z.string().optional(),
  /**
   * #2194 画像を、GCS のバケットではなく手元のフォルダに置く（手元の起動・結合テスト用）。
   * 本番では効かない。`BUSINESS_MEDIA_BASE_URL` は画像の URL の前半（未設定なら公開用の CDN）。
   */
  BUSINESS_MEDIA_LOCAL_DIR: z.string().optional(),
  BUSINESS_MEDIA_BASE_URL: z.string().url().optional(),
  /**
   * #2194 Google の API（Places / Geocoding / Custom Search）の代わりに呼ぶ宛先。例: `http://localhost:4400`
   * 手元と試験で、本物を呼ばずに代役の応答を返すため。未設定なら Google へ行く。本番では効かない。
   */
  GOOGLE_API_ORIGIN: z.string().url().optional(),
  /**
   * #2197 決済の相手。`fake` = お試し（お金は動かない） / `stripe` = 本物 / `off` = 使わない（口は 503）。
   * 未設定なら、本番は `off`、ほかは `fake`。取り違え（本番でお試し・本番以外で本番の鍵）は起動時に止める
   * （v1/business/payments/gateway/payment-gateways.ts）。
   */
  PAYMENTS_PROVIDER: z.enum(['off', 'fake', 'stripe']).optional(),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_PUBLISHABLE_KEY: z.string().optional(),
  /** 通知の送り先は 3 つあり、署名の秘密も別々（当社の口座・店の口座・店の口座の審査） */
  STRIPE_WEBHOOK_SECRET_PLATFORM: z.string().optional(),
  STRIPE_WEBHOOK_SECRET_CONNECT: z.string().optional(),
  STRIPE_WEBHOOK_SECRET_ACCOUNTS: z.string().optional(),
  /**
   * #2197 利用料の請求書に載せる発行者。登録番号は、適格請求書発行事業者の登録が済んでから入れる
   * （空の間は «登録番号なし» の請求書になり、画面にもそう表示する）。
   */
  BILLING_ISSUER_NAME: z.string().max(100).optional(),
  BILLING_ISSUER_ADDRESS: z.string().max(300).optional(),
  BILLING_REGISTRATION_NUMBER: z
    .string()
    .regex(/^T\d{13}$/)
    .optional(),
  /** #2194 店向けの画面と客の予約の画面の URL の前半。客へ送るリンクに使う。未設定ならリンクを作れない */
  BUSINESS_WEB_BASE_URL: z.string().url().optional(),
  /**
   * #2281 AI サービスから接続するときの、この API の公開 URL（`https://api.example.com`）。
   * 認可の仕様が、この値と接続先の URL の完全一致を求める。未設定なら AI サービスからの接続を提供しない
   */
  MCP_PUBLIC_URL: z
    .string()
    .url()
    .transform((url) => new URL(url).origin)
    .optional(),
  /**
   * #2194 電話の AI の音声モデル。鍵が無い環境では、文字の会話だけが使える。
   *
   * ⚠️ `GOOGLE_API_KEY` を流用しない。音声は使った分だけ費用がかかるので、鍵ごとに上限を設けて止められるようにする。
   */
  GEMINI_API_KEY: z.string().min(1).optional(),
  OPENAI_API_KEY: z.string().min(1).optional(),
  VOICE_GEMINI_MODEL: z.string().default('gemini-live-1'),
  VOICE_GEMINI_VOICE: z.string().default('Kore'),
  VOICE_OPENAI_MODEL: z.string().default('gpt-realtime-2.1'),
  VOICE_OPENAI_VOICE: z.string().default('marin'),
  /** 使ってよい量。1 店舗の 1 日の件数 / 1 通話の分数 / 全店舗の 1 か月の分数と費用（例: `50000 JPY`） */
  VOICE_LIVE_CALLS_PER_DAY: z.coerce.number().int().min(0).default(50),
  VOICE_LIVE_CALL_MINUTES: z.coerce.number().min(1).max(14).default(10),
  VOICE_LIVE_MINUTES_PER_MONTH: z.coerce.number().min(0).default(600),
  VOICE_LIVE_COST_PER_MONTH: z
    .string()
    .regex(/^\d+(\.\d+)? [A-Z]{3}$/)
    .transform((value) => {
      const [amount, currency] = value.split(' ');
      return { amount: Number(amount), currency };
    })
    .optional(),
  /** 音声モデルの代役の宛先（例: `ws://localhost:4500`）。手元と試験で使う。本番では効かない */
  VOICE_LIVE_ORIGIN: z.string().url().optional(),
  /** #2194 電話回線の会社。番号を契約するまで未設定（webhook は 404） */
  VONAGE_APPLICATION_ID: z.string().optional(),
  VONAGE_PRIVATE_KEY_BASE64: z.string().optional(),
  VONAGE_SIGNATURE_SECRET: z.string().min(32).optional(),
  /**
   * #2267 お客様への通知のメール（Resend）。3 つがそろったときだけ、実際に送信する（不足は起動時のログに出る）。
   * 送信元は、送信サービスで認証したドメインのアドレス（例: `notify@example.com`）
   */
  RESEND_API_KEY: z.string().optional(),
  MESSAGE_EMAIL_FROM: z.string().optional(),
  RESEND_WEBHOOK_SECRET: z.string().optional(),
  /** #2267 お客様への通知の SMS（Vonage）。4 つがそろったときだけ、実際に送信する。電話の受付の設定とは別に登録する */
  SMS_VONAGE_APPLICATION_ID: z.string().optional(),
  SMS_VONAGE_PRIVATE_KEY_BASE64: z.string().optional(),
  SMS_VONAGE_FROM: z.string().optional(),
  SMS_VONAGE_SIGNATURE_SECRET: z.string().optional(),
  /**
   * #2267 実際に送信してよい宛先（カンマ区切り。メールアドレス・`@ドメイン`・`+81` で始まる電話番号）。
   * 本番以外では、未設定ならどの宛先にも送信しない。本番では、設定したときだけ宛先を限定する
   */
  MESSAGE_ALLOWED_RECIPIENTS: z.string().optional(),
  /** #2267 通知に記載する URL の短いドメイン（例: `https://example.jp`）。未設定なら BUSINESS_WEB_BASE_URL */
  GUEST_LINK_BASE_URL: z.string().url().optional(),
  /** #2194 POS への通知を localhost にも送る（手元の模擬の POS と試験で使う）。本番では効かない */
  PARTNER_WEBHOOK_ALLOW_LOCAL: z.enum(['true', 'false']).optional(),
  /** #2282 予約のメモの録音を文字に変換する相手。`sample` は見本の結果を返す（動作確認用。本番では効かない） */
  BOOKING_MEMO_TRANSCRIBER: z.enum(['off', 'sample']).default('off'),
});

/**
 * 環境変数を検証し、型付きで取得する関数。
 * 必須変数が不足・誤設定されている場合はエラーを投げてアプリ起動を中断する。
 *
 * @returns {z.infer<typeof envSchema>} 検証済みの環境変数オブジェクト
 */
function loadValidatedEnv(): z.infer<typeof envSchema> {
  const parsedEnv = envSchema.safeParse(process.env);

  if (!parsedEnv.success) {
    console.error('❌ Failed to validate environment variables:');
    console.table(parsedEnv.error.flatten().fieldErrors);
    throw new Error(
      'Invalid environment variables. Please check your .env file or runtime environment.',
    );
  }

  return parsedEnv.data;
}

/**
 * 型安全かつ検証済みの環境変数オブジェクト。
 * 他のモジュールからはこの `env` を使って値にアクセスする。
 */
export const env = loadValidatedEnv();
