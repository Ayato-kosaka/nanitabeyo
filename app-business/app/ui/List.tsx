import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { cx } from "../lib/cx";

/** 1px の線で区切った一覧。1 件ずつを枠で囲まない */
export function List({ label, children, className }: { label?: string; children: ReactNode; className?: string }) {
	return (
		<ul aria-label={label} className={cx("divide-y divide-line border-y border-line", className)}>
			{children}
		</ul>
	);
}

export function ListRow({
	title,
	description,
	leading,
	trailing,
	to,
	onClick,
}: {
	title: ReactNode;
	description?: ReactNode;
	leading?: ReactNode;
	trailing?: ReactNode;
	to?: string;
	onClick?: () => void;
}) {
	const body = (
		<>
			{leading}
			<span className="flex min-w-0 flex-1 flex-col text-left">
				<span className="text-body font-semibold text-ink">{title}</span>
				{description && <span className="text-note text-ink-3">{description}</span>}
			</span>
			{trailing}
			{(to || onClick) && <ChevronRight aria-hidden className="size-5 shrink-0 text-ink-3" />}
		</>
	);
	const row = "flex min-h-14 w-full items-center gap-3 px-3 py-2.5";
	return (
		<li>
			{to ? (
				<Link to={to} className={cx(row, "hover-fine:bg-surface-2 active:bg-surface-2")}>
					{body}
				</Link>
			) : onClick ? (
				<button type="button" onClick={onClick} className={cx(row, "hover-fine:bg-surface-2 active:bg-surface-2")}>
					{body}
				</button>
			) : (
				<div className={row}>{body}</div>
			)}
		</li>
	);
}

/** 項目と値の組（予約の詳細・店の情報）。値が無いときは «—» でなく «未入力» など意味で書く */
export function Facts({ items }: { items: readonly { label: string; value: ReactNode }[] }) {
	return (
		<dl className="grid grid-cols-[88px_1fr] gap-x-3 gap-y-2.5">
			{items.map((item) => (
				<div key={item.label} className="contents">
					<dt className="text-note leading-[1.7] text-ink-3">{item.label}</dt>
					<dd className="text-body text-pretty text-ink">{item.value}</dd>
				</div>
			))}
		</dl>
	);
}
