import type { ReactNode } from "react";

/**
 * 次へ進むボタンの帯。スマホでは親指の届く画面の下に付いたままにする。
 * キーボードが出ている間も隠れないように、固定（fixed）ではなく sticky にする。
 */
export function BottomBar({ children }: { children: ReactNode }) {
	return (
		<div className="sticky bottom-0 z-10 -mx-gutter mt-2 border-t border-line bg-surface px-gutter pt-3 pb-[max(12px,env(safe-area-inset-bottom))]">
			{children}
		</div>
	);
}
