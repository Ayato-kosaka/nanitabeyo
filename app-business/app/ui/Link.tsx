import { ArrowRight } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { cx } from "../lib/cx";

const TEXT_LINK = cx(
	"relative inline-flex w-fit shrink-0 items-center gap-1 text-sub leading-[18px] font-medium whitespace-nowrap",
	"after:absolute after:-inset-x-1 after:-inset-y-[7px] hover-fine:underline hover-fine:underline-offset-4 pointer-coarse:after:-inset-y-[13px]",
);

/** 次の画面へ移る文字のリンク。末尾の矢印で、押せることを示す。押せる範囲は上下に広げてある */
export function TextLink({
	to,
	tone = "link",
	children,
}: {
	to: string;
	/** 要対応のカードの中では、カードと同じ色にする */
	tone?: "link" | "alert" | "caution";
	children: ReactNode;
}) {
	return (
		<Link
			to={to}
			className={cx(TEXT_LINK, tone === "link" ? "text-link" : tone === "alert" ? "text-alert" : "text-caution-ink")}>
			{children}
			<ArrowRight aria-hidden className="size-3" strokeWidth={2} />
		</Link>
	);
}

/** 画面を移らずに、その場で行う操作（読み直すなど）。リンクと同じ位置に置くので、矢印だけを付けない */
export const TextButton = ({ onClick, children }: { onClick: () => void; children: ReactNode }) => (
	<button type="button" onClick={onClick} className={cx(TEXT_LINK, "text-link")}>
		{children}
	</button>
);
