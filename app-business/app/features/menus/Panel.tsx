import type { ReactNode } from "react";
import { cx } from "../../lib/cx";

export const PANEL = "rounded-l border border-line bg-surface";

/** 画面の地の上に置く白い面。見出し行（題・補足・右端の操作）と内容でできている */
export function Panel({
	title,
	description,
	aside,
	isFlush,
	className,
	children,
}: {
	title?: string;
	description?: ReactNode;
	/** 見出し行の右端に置く操作 */
	aside?: ReactNode;
	/** 一覧と表は、面の端まで広げる */
	isFlush?: boolean;
	className?: string;
	children: ReactNode;
}) {
	return (
		<section aria-label={title} className={cx(PANEL, "flex min-w-0 flex-col", className)}>
			{(title || aside) && (
				<div
					className={cx(
						"flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-line px-[18px] py-1.5 max-md:px-4",
						aside ? "min-h-14" : "min-h-[49px]",
					)}>
					<div
						className={cx(
							"flex flex-1 flex-wrap items-baseline gap-x-2.5",
							// 補足が無ければ、狭い幅でも題と右端の操作を 1 行に収める
							description ? "min-w-[min(100%,10rem)]" : "min-w-fit",
						)}>
						{title && <h2 className="text-section font-bold text-ink">{title}</h2>}
						{description && <p className="text-sub text-ink-3">{description}</p>}
					</div>
					{aside && <div className="flex min-w-0 flex-wrap items-center gap-2">{aside}</div>}
				</div>
			)}
			<div className={cx("min-w-0 flex-1", !isFlush && "p-[18px] max-md:p-4")}>{children}</div>
		</section>
	);
}
