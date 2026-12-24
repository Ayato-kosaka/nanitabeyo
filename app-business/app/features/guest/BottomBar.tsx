import type { ReactNode } from "react";

/**
 * 次へ進むボタンの帯。スマホでは親指の届く画面の下に付いたままにする。
 * キーボードが出ている間も隠れないように、固定（fixed）ではなく sticky にする。
 *
 * 断られた理由（notice）はボタンのすぐ上に出す。本文の側に置くと、途中まで流した画面で押した人からは見えない。
 */
export function BottomBar({ notice, children }: { notice?: ReactNode; children: ReactNode }) {
	return (
		<div className="sticky bottom-0 z-10 -mx-gutter mt-2 border-t border-line bg-surface px-gutter pt-3 pb-[max(12px,env(safe-area-inset-bottom))]">
			{notice && <div className="flex flex-col gap-2 pb-3">{notice}</div>}
			{children}
		</div>
	);
}
