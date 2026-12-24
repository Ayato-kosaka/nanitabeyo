import { Prisma } from '../../../../shared/prisma/client';

/**
 * #2194 店が決めた値を、一般向けの口と取り込みが上書きしない・見せないための条件。
 *
 * 【設計】`locked_columns` と `hidden_at` はまだ無い DB がある。列を直に書くと、その DB では文ごと失敗して
 * 店のページが開かなくなる。行を JSON にしてから読めば、列が無いときは «鍵なし・隠していない» になる。
 * 主キーで 1 店に絞った文だけで使うこと（行を丸ごと JSON にするので、一覧には向かない）。
 */
export const isColumnLocked = (column: string) => Prisma.sql`
  COALESCE(to_jsonb(restaurants) -> 'locked_columns' @> to_jsonb(${column}::text), false)`;

export const isShownLink = Prisma.sql`to_jsonb(restaurant_links) ->> 'hidden_at' IS NULL`;
