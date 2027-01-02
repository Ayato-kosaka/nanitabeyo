import { isStorableText } from '@shared/domain/storableText';

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);

const parse = (value: string): URL | null => {
  try {
    return new URL(value);
  } catch {
    return null;
  }
};

export const isLoopback = (url: URL) =>
  url.protocol === 'http:' && LOOPBACK.has(url.hostname);

/** 登録してよい戻り先。https か、利用者の端末の中のプログラム（loopback）だけ */
export function isUsableRedirectUri(value: string): boolean {
  const url = parse(value);
  if (!url || value.includes('#') || !isStorableText(value)) return false;
  if (url.username !== '' || url.password !== '') return false;
  return url.protocol === 'https:' || isLoopback(url);
}

/**
 * 要求の戻り先が、登録済みのものか。完全一致だけを認める。
 * 端末の中のプログラムは起動のたびにポートが変わるため、ポートだけを比べない（RFC 8252 §7.3）
 */
export function isRegisteredRedirect(
  requested: string,
  registered: readonly string[],
): boolean {
  if (registered.includes(requested)) return true;
  const url = parse(requested);
  if (!url || !isLoopback(url) || !isUsableRedirectUri(requested)) return false;
  const withoutPort = (value: URL) =>
    `${value.hostname}${value.pathname}${value.search}`;
  return registered.some((value) => {
    const candidate = parse(value);
    return (
      candidate !== null &&
      isLoopback(candidate) &&
      withoutPort(candidate) === withoutPort(url)
    );
  });
}
