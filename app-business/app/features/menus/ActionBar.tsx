import type { ComponentProps } from "react";
import { cx } from "../../lib/cx";
import { trackActionBar } from "../../ui";

/** 画面の下に固定する操作の行（登録・保存・選択した料理への一括の操作）。通知は、この行の上に表示する（ui/actionBar.ts） */
export function ActionBar({ className, ...props }: Omit<ComponentProps<"div">, "ref">) {
	return (
		<div
			ref={trackActionBar}
			className={cx(
				"fixed inset-x-0 bottom-0 z-30 flex animate-sheet-up border-t border-line bg-surface px-gutter py-2.5 shadow-e2 max-md:bottom-[calc(56px+env(safe-area-inset-bottom))] md:left-(--rail-w)",
				className,
			)}
			{...props}
		/>
	);
}
