import { cx } from "../lib/cx";
import type { SectionKey } from "./screens";

/**
 * #2243 移動のアイコン。22px でも形が読めるように、線ではなく塗りで描く。
 * 状態は色だけで変え、形は変えない（選択中だけ塗りにすると、並びの中で位置が動いて見える）。
 */
const PATHS: Record<SectionKey | "more", string> = {
	home: "M12 3 3 10.5V21h6v-6h6v6h6V10.5z",
	ledger: "M7 2v2H4a1 1 0 0 0-1 1v15a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1h-3V2h-2v2H9V2zM5 9h14v10H5zm2 2v2h6v-2zm4 4v2h6v-2z",
	inbox: "M4 4h16v16H4zm2 2v8h3.5a2.5 2.5 0 0 0 5 0H18V6z",
	guests: "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zm0 2c-4 0-7 2-7 5v2h14v-2c0-3-3-5-7-5zm8-2a3.5 3.5 0 0 0 0-7v7zm1 2v7h4v-2c0-2.6-1.6-4.3-4-5z",
	shop: "M4 3h16l2 6a3 3 0 0 1-2 2.8V21H4v-9.2A3 3 0 0 1 2 9zm3 10v5h7v-5z",
	menus: "M7 2v8a2.5 2.5 0 0 1-1.5 2.3V22h-2v-9.7A2.5 2.5 0 0 1 2 10V2h1.5v7H4.3V2h1v7H6V2zM19 2v20h-2v-8h-3V8c0-3 2-6 5-6z",
	insights: "M4 20V11h4v9zm6 0V4h4v16zm6 0v-6h4v6z",
	promotion: "M3 9v6h4l9 5V4L7 9zm15 .5v5a3 3 0 0 0 0-5z",
	settings: "M10 2h4l.6 2.8 2.1 1.2 2.7-.9 2 3.5-2.1 1.9v2.4l2.1 1.9-2 3.5-2.7-.9-2.1 1.2L14 22h-4l-.6-2.8-2.1-1.2-2.7.9-2-3.5 2.1-1.9v-2.4L2.6 8.6l2-3.5 2.7.9 2.1-1.2zm2 6.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z",
	org: "M4 3h10v6h6v12H4zm3 3v2h4V6zm0 4v2h4v-2zm0 4v2h4v-2zm8-2v2h2v-2zm0 4v2h2v-2z",
	more: "M5 10a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm7 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4zm7 0a2 2 0 1 0 0 4 2 2 0 0 0 0-4z",
};

export const NavIcon = ({ of, className }: { of: SectionKey | "more"; className?: string }) => (
	<svg aria-hidden viewBox="0 0 24 24" className={cx("size-[22px] shrink-0", className)}>
		<path fill="currentColor" fillRule="evenodd" d={PATHS[of]} />
	</svg>
);
