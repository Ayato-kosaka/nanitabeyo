import type { GuestReservation } from "@shared/contracts/guestBooking";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, Notice } from "../../ui";
import { guestProblem, tokenPathOf, useGuestApi } from "./api";
import { Block } from "./Block";
import { useGuestT } from "./format";
import { manageMessages } from "./manageMessages";

const MINUTES = [10, 15, 20, 30] as const;

/** 当日に «◯分遅れます» を店の台帳へ伝える。電話をかけなくて済むように、押すだけにする */
export function LateForm({ token, booking, onSent }: { token: string; booking: GuestReservation; onSent: () => void }) {
	const t = useT(manageMessages);
	const common = useGuestT();
	const call = useGuestApi();
	const [busy, setBusy] = useState<number | null>(null);
	const [problem, setProblem] = useState<unknown>(null);
	const send = async (minutes: number) => {
		setBusy(minutes);
		setProblem(null);
		try {
			await call(tokenPathOf(token, "/late"), { method: "POST", body: { minutes } });
			onSent();
		} catch (error) {
			setProblem(error);
		} finally {
			setBusy(null);
		}
	};
	return (
		<Block title={t("late")}>
			<p aria-live="polite" className="text-note text-ink-2">
				{booking.lateMinutes ? t("lateSent", { n: booking.lateMinutes }) : t("lateChoose")}
			</p>
			<div className="grid grid-cols-4 gap-2">
				{MINUTES.map((minutes) => (
					<Button
						key={minutes}
						isBusy={busy === minutes}
						aria-pressed={booking.lateMinutes === minutes}
						className={booking.lateMinutes === minutes ? "border-2 border-ink bg-surface-2 px-1" : "px-1"}
						onClick={() => busy === null && void send(minutes)}>
						{t("lateMinutes", { n: minutes })}
					</Button>
				))}
			</div>
			{problem !== null && (
				<div role="alert">
					<Notice tone="danger">
						<p>{common(guestProblem(problem))}</p>
					</Notice>
				</div>
			)}
		</Block>
	);
}
