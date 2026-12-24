import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";
import { cx } from "../../lib/cx";

/** 数字の一覧。1 つずつを枠で囲まず、上の 1px の線と余白で分ける */
export const Figures = ({ children, className }: { children: ReactNode; className?: string }) => (
	<dl className={cx("grid grid-cols-2 gap-x-6 gap-y-5 lg:grid-cols-3", className)}>{children}</dl>
);

export function Figure({
	label,
	value,
	change,
	trend,
	note,
	className,
}: {
	label: string;
	value: ReactNode;
	change?: string | null;
	/** 矢印の向き。良し悪しは決めない（キャンセルの増加と来店の増加では意味が逆になる） */
	trend?: number;
	note?: ReactNode;
	className?: string;
}) {
	const Arrow = !trend ? null : trend > 0 ? ArrowUpRight : ArrowDownRight;
	return (
		<div className={cx("flex min-w-0 flex-col gap-0.5 border-t border-line-strong pt-2", className)}>
			<dt className="text-note font-semibold text-ink-2">{label}</dt>
			<dd className="text-figure leading-tight font-bold break-words">{value}</dd>
			{change && (
				<dd className="flex items-start gap-1 text-note text-ink-2">
					{Arrow && <Arrow aria-hidden className="mt-0.5 size-4 shrink-0" />}
					{change}
				</dd>
			)}
			{note && <dd className="text-note text-ink-3">{note}</dd>}
		</div>
	);
}
