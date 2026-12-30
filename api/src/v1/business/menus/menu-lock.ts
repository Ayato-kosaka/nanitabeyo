import type { Tx } from '../../../core/business';

/** 並び順・件数の上限・見出しの名前を、同時に行われた 2 つの操作で重複させない */
export const lockMenu = (tx: Tx, storeId: string) =>
  tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`menu:${storeId}`}, 0))`;

/** 翻訳の元になる日本語が変わるか */
export const isRenamed = (
  before: { name: string; description?: string | null },
  input: { name?: string; description?: string | null },
): boolean =>
  (input.name !== undefined && input.name !== before.name) ||
  (input.description !== undefined &&
    input.description !== (before.description ?? null));
