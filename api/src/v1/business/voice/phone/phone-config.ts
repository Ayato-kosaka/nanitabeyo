import { Injectable } from '@nestjs/common';
import { env } from '../../../../core/config/env';
import type { VonageAccount } from './vonage';

/**
 * #2194 電話回線の会社の設定。番号を契約するまでは全部が空で、webhook は 404 を返す。
 */
@Injectable()
export class PhoneConfig {
  /** webhook の署名の秘密 */
  signatureSecret: string | null = env.VONAGE_SIGNATURE_SECRET ?? null;
  account: VonageAccount | null =
    env.VONAGE_APPLICATION_ID && env.VONAGE_PRIVATE_KEY_BASE64
      ? {
          applicationId: env.VONAGE_APPLICATION_ID,
          privateKeyPem: Buffer.from(
            env.VONAGE_PRIVATE_KEY_BASE64,
            'base64',
          ).toString('utf8'),
          origin: 'https://api.nexmo.com',
        }
      : null;
  /** この API の、外から見える URL */
  baseUrl = env.CLOUD_RUN_URL;
}
