import type { ComponentProps } from "react";
import { cx } from "../../lib/cx";

/**
 * 画面の下に固定する操作の行（登録・保存・選択した料理への一括の操作）。
 *
 * 【設計】操作の失敗は、閉じるまで消えない通知で表示する。通知の位置は画面の下のため、幅の狭い画面では
 * この行のボタンに重なり、再度の登録ができなくなる。この行を表示している間は、通知をこの行の上に表示する。
 */
export function ActionBar({ className, isTall, ...props }: ComponentProps<"div"> & { isTall?: boolean }) {
	return (
		<div
			className={cx(
				"fixed inset-x-0 bottom-0 z-30 flex animate-sheet-up border-t border-line bg-surface px-gutter py-2.5 shadow-e2 max-md:bottom-[calc(56px+env(safe-area-inset-bottom))] md:left-(--rail-w)",
				isTall
					? "[:root:has(&)_.toast-clear-of-actions]:bottom-[calc(132px+env(safe-area-inset-bottom))] max-md:[:root:has(&)_.toast-clear-of-actions]:bottom-[calc(188px+env(safe-area-inset-bottom))] xl:[:root:has(&)_.toast-clear-of-actions]:bottom-20"
					: "[:root:has(&)_.toast-clear-of-actions]:bottom-20 max-md:[:root:has(&)_.toast-clear-of-actions]:bottom-[calc(136px+env(safe-area-inset-bottom))]",
				className,
			)}
			{...props}
		/>
	);
}
