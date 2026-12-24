import { remainingUntil } from "@shared/domain/guestBooking";
import { useEffect, useReducer } from "react";
import { cx } from "../../lib/cx";
import { Button } from "../../ui";
import { useGuestFormat, useGuestT } from "./format";

/** 1 秒ごとに進む «いま»。止めているときは動かさない */
export function useNow(isRunning = true): number {
	const [, tick] = useReducer((count: number) => count + 1, 0);
	useEffect(() => {
		if (!isRunning) return;
		const timer = setInterval(tick, 1000);
		return () => clearInterval(timer);
	}, [isRunning]);
	// 描くたびに読む。覚えておくと、押さえを取り直した直後に «あと 10:01» と出る
	return Date.now();
}

/**
 * 選んだ日時と人数、押さえの残り。入力の間ずっと上に出ている。
 * 残りは毎秒読み上げない。読み上げるのは «残り 2 分» と «切れた» のときだけ。
 */
export function HoldBar({
	summary,
	expiresMs,
	onChange,
	onExtend,
	isExtending,
}: {
	summary: string;
	expiresMs: number;
	onChange: () => void;
	onExtend: () => void;
	isExtending: boolean;
}) {
	const t = useGuestT();
	const { left } = useGuestFormat();
	const now = useNow();
	const { isShort, isOver } = remainingUntil(expiresMs, now);
	return (
		<div className="sticky top-0 z-20 -mx-gutter border-b border-line bg-surface px-gutter py-2">
			<div className="flex items-center justify-between gap-3">
				<p className="min-w-0 text-section font-bold">{summary}</p>
				<Button variant="quiet" className="-mr-2 shrink-0 underline underline-offset-4" onClick={onChange}>
					{t("change")}
				</Button>
			</div>
			{!isOver && (
				<div className="flex min-h-7 flex-wrap items-center gap-x-3">
					<p role="timer" className={cx("text-note", isShort ? "font-bold text-warn" : "text-ink-3")}>
						{t("holdLeft", { left: left(expiresMs, now) })}
					</p>
					{isShort && (
						<button
							type="button"
							aria-disabled={isExtending || undefined}
							onClick={() => !isExtending && onExtend()}
							className="min-h-tap text-note font-bold underline underline-offset-4">
							{t("holdExtend")}
						</button>
					)}
				</div>
			)}
			<p aria-live="polite" className="sr-only">
				{isOver ? t("holdOverTitle") : isShort ? t("holdLeft", { left: "2:00" }) : ""}
			</p>
		</div>
	);
}
