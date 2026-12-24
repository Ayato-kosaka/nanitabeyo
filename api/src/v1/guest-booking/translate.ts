/**
 * #2194 店が入れた訳（`translations` 列。{"en": {"name": ""}}）から、客の言葉のものを選ぶ。
 * 訳が無い・空の項目は undefined。呼ぶ側が元の文を出す（空の欄を客に見せない）。
 */
type Text = {
  name?: string;
  description?: string;
  label?: string;
  /** 選択肢の値 → 見せる文 */
  options?: Readonly<Record<string, string>>;
};
export function translate(translations: unknown, language: string): Text {
  const found = (translations as Record<string, Text> | null)?.[language] ?? {};
  return Object.fromEntries(
    Object.entries(found).filter(([, value]) => Boolean(value)),
  );
}

/** `accept-language` の先頭の言葉（ja-JP → ja）。読めなければ日本語 */
export function languageOf(header: string | undefined): string {
  const first = header?.split(',')[0].split(';')[0].trim().toLowerCase() ?? '';
  return /^[a-z]{2,3}(-|$)/.test(first) ? first.split('-')[0] : 'ja';
}
