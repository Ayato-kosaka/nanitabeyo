import type { ComponentProps, ReactNode } from "react";
import { cx } from "../lib/cx";
import { trackActionBar } from "./actionBar";

/**
 * 画面の下に固定する操作の行（登録・保存・まとめての変更）。
 * 帯は画面の幅いっぱいに引き、中身の左右の端は Page の本文とそろえる。
 */
export function BottomBar({
	isRaised = false,
	hasNav = true,
	className,
	children,
	...props
}: {
	/** 変更したときだけ出る帯。影を付け、下から出す */
	isRaised?: boolean;
	/** 左の移動・スマートフォンの下の移動がある画面か（POS の中の画面には無い） */
	hasNav?: boolean;
	className?: string;
	children: ReactNode;
} & Pick<ComponentProps<"div">, "role" | "aria-label">) {
	return (
		<div
			ref={trackActionBar}
			className={cx(
				"no-print fixed inset-x-0 bottom-0 z-30 border-t border-line bg-surface",
				isRaised && "animate-sheet-up shadow-e2",
				hasNav && "max-md:bottom-[calc(56px+env(safe-area-inset-bottom))] md:left-(--rail-w)",
			)}>
			<div
				className={cx(
					"mx-auto flex w-full max-w-[calc(1160px+2*var(--gutter))] items-center gap-2 px-gutter py-2.5",
					className,
				)}
				{...props}>
				{children}
			</div>
		</div>
	);
}
