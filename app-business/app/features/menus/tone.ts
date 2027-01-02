/**
 * 操作と選択に使う青の指定。画面の共通の色（--link・--link-tint）が定義されていればそれを使い、
 * 無い場合は既存の役割の色で代替する。
 */
export const LINK_TEXT = "text-[color:var(--link,var(--focus))]";
export const LINK_BORDER = "border-[color:var(--link,var(--focus))]";
export const LINK_TINT = "bg-[color:var(--link-tint,var(--surface-2))]";
export const LINK_ACCENT = "accent-[color:var(--link,var(--focus))]";
