import { isLinkCode } from '@shared/domain/guestLink';
import { maskSensitiveFields } from '../interceptors/response-wrap.utils';

/**
 * #2194 客の氏名・電話・メモ・決済の秘密が載る口では、本文もクエリもログ（→ BigQuery）へ出さない。
 *
 * 【設計】キー名を伏せる方式（maskSensitiveFields）では足りない。guestName・note・配列の中身・
 * 例外の文面に混ざる値を、名前では追いきれない。口の単位で «丸ごと出さない» にする。
 */
const PRIVATE_PATHS = [
  /^\/v1\/(admin|business|partner|booking|webhooks)(\/|$)/,
  /^\/v1\/restaurants\/[^/]+\/(booking|post-campaign)(\/|$)/,
  // #2377 コメント・返信の本文と、通報・報告の自由記述。第三者の個人情報が書かれる場合がある
  /^\/v1\/dish-reviews\/[^/]+\/comments(\/|$)/,
  /^\/v1\/restaurants\/[^/]+\/replies$/,
  /^\/v1\/(content-reports|restaurant-reports)$/,
  /^\/v1\/(post-campaigns|users\/me\/reward(s|-account))(\/|$)/,
  /^\/internal\/(booking|payments|voice|channels)(\/|$)/,
  /^\/(mcp|oauth)(\/|$)/,
];

export const NOT_LOGGED = '[not logged]';

const pathOf = (url: string | undefined) => (url ?? '').split(/[?#]/)[0];

export function isPrivatePath(url: string | undefined): boolean {
  const path = pathOf(url);
  return PRIVATE_PATHS.some((pattern) => pattern.test(path));
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
/** 予約の確認ページのように、パスの中の文字列そのものが合言葉になっている口がある */
const hideSecretSegments = (path: string) =>
  path
    .split('/')
    .map((segment) =>
      isLinkCode(segment) || (segment.length > 24 && !UUID.test(segment))
        ? ':secret'
        : segment,
    )
    .join('/');

export function payloadForLog(
  url: string | undefined,
  body: unknown,
): { url: string; payload: unknown } {
  if (!isPrivatePath(url)) {
    return { url: url ?? '', payload: maskSensitiveFields(body) };
  }
  return { url: hideSecretSegments(pathOf(url)), payload: NOT_LOGGED };
}

/** 文面の中の «値» を落とす。表・列・制約の名前（識別子）だけは調査に要るので残す */
const IDENTIFIER = /^["'`][a-z_][a-z0-9_.]*["'`]$/;
function withoutValues(message: string): string {
  // Prisma の引数の誤りは、呼び出しの中身を丸ごと文面に入れてくる。最後の 1 行だけが理由
  const lines = message.split('\n').filter((line) => line.trim() !== '');
  return (lines.at(-1) ?? '')
    .replace(/(["'`])(?:(?!\1).)*\1/g, (quoted) =>
      IDENTIFIER.test(quoted) ? quoted : '…',
    )
    .replace(/\d{4,}/g, '…')
    .slice(0, 300);
}

/** 例外を、客の情報を含まない形にする */
export function describeErrorForLog(error: unknown): Record<string, unknown> {
  if (!(error instanceof Error)) return { name: typeof error };
  const { code, cause } = error as Error & { code?: unknown };
  const original = (cause as { originalCode?: unknown } | undefined)
    ?.originalCode;
  return {
    name: error.name,
    code: typeof code === 'string' ? code : undefined,
    db_code: typeof original === 'string' ? original : undefined,
    message: withoutValues(error.message),
    frames: (error.stack ?? '')
      .split('\n')
      .filter((line) => /^\s+at /.test(line))
      .slice(0, 12)
      .map((line) => line.trim()),
  };
}
