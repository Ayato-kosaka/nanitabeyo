import { ChevronRight } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { cx } from "../lib/cx";
import { FRAME, useSurface } from "./surface";

/**
 * 1px の線で区切った一覧。1 件ずつを枠で囲まない。画面の地の上では、一覧全体を白い面にする。
 * 順番のある一覧は as="ol"、開閉する行や設定の行を並べるときは as="div"
 */
export function List({
	label,
	children,
	className,
	testId,
	as: Tag = "ul",
}: {
	label?: string;
	children: ReactNode;
	className?: string;
	testId?: string;
	as?: "ul" | "ol" | "div" | "dl";
}) {
	const surface = useSurface();
	return (
		<Tag
			aria-label={label}
			data-testid={testId}
			data-flush={surface === "panel" || undefined}
			className={cx(
				"divide-y divide-line-row",
				surface === "page" ? cx(FRAME, "overflow-hidden") : surface === "plain" && "border-y border-line-row",
				// 画面ごとに書いた行も、面の見出しと同じ左端にそろえる。ListRow は自分で余白を持つ
				surface !== "plain" && "[&>:not([data-row])]:px-[18px] max-md:[&>:not([data-row])]:px-4",
				className,
			)}>
			{children}
		</Tag>
	);
}

export function ListRow({
	title,
	description,
	leading,
	trailing,
	to,
	state,
	onClick,
}: {
	title: ReactNode;
	description?: ReactNode;
	leading?: ReactNode;
	trailing?: ReactNode;
	to?: string;
	/** 移った先の画面へ渡す値 */
	state?: unknown;
	onClick?: () => void;
}) {
	const body = (
		<>
			{leading}
			{/* 1 行なら行の高さは変わらない。折り返したときだけ、罫線との間が空く */}
			<span className={cx("flex min-w-0 flex-1 flex-col text-left", !description && "py-1.5")}>
				<span className="text-body font-medium text-ink">{title}</span>
				{description && <span className="text-sub text-ink-3">{description}</span>}
			</span>
			{trailing}
			{(to || onClick) && <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-4" />}
		</>
	);
	const isWide = useSurface() !== "plain";
	const row = cx(
		"flex w-full items-center gap-3 focus-visible:-outline-offset-2",
		description ? "min-h-[60px] py-2.5" : "min-h-[49px] py-1.5",
		isWide ? "px-[18px] max-md:px-4" : "px-3",
	);
	return (
		<li data-row>
			{to ? (
				<Link to={to} state={state} className={cx(row, "hover-fine:bg-quiet active:bg-surface-2")}>
					{body}
				</Link>
			) : onClick ? (
				<button type="button" onClick={onClick} className={cx(row, "hover-fine:bg-quiet active:bg-surface-2")}>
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
		<dl className="grid grid-cols-[minmax(88px,auto)_1fr] gap-x-3 gap-y-2.5">
			{items.map((item) => (
				<div key={item.label} className="contents">
					<dt className="max-w-36 text-note leading-[1.7] text-ink-3">{item.label}</dt>
					<dd className="text-body text-pretty text-ink">{item.value}</dd>
				</div>
			))}
		</dl>
	);
}
