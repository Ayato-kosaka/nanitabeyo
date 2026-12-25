import { env } from '../core/config/env';

/** 店舗の担当者向け。ログインと同意が必要 */
export const BUSINESS_PATH = '/mcp/business';
/** 利用者向け。店舗の公開情報の範囲だけを扱う */
export const GUEST_PATH = '/mcp';

export type AiServiceUrls = {
  /** 認可サーバーの識別子（RFC 8414）。末尾に / を付けない */
  issuer: string;
  /** 店舗向けの入口の識別子（RFC 8707）。AI サービスに登録する URL と完全に一致する */
  resource: string;
  resourceMetadata: string;
  guest: string;
  /** 同意の画面。店舗管理画面のドメインにあり、いつものログインをそのまま使う */
  consentPage: (requestId: string) => string;
};

/** #2281 この環境で AI サービスからの接続を提供していなければ null（公開の URL が決まっていない） */
export function aiServiceUrls(): AiServiceUrls | null {
  const { MCP_PUBLIC_URL: origin, BUSINESS_WEB_BASE_URL: web } = env;
  if (!origin || !web) return null;
  return {
    issuer: origin,
    resource: `${origin}${BUSINESS_PATH}`,
    resourceMetadata: `${origin}/.well-known/oauth-protected-resource${BUSINESS_PATH}`,
    guest: `${origin}${GUEST_PATH}`,
    consentPage: (requestId) => {
      const url = new URL('/app/ai-connect', web);
      url.searchParams.set('request', requestId);
      return url.toString();
    },
  };
}
