import type { GuestReservation } from "@shared/contracts/guestBooking";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { Button, ChipGroup, Notice } from "../../ui";
import { guestProblem, tokenPathOf, useGuestApi } from "./api";
import { Block } from "./Block";
import { useGuestT } from "./format";
import { manageMessages } from "./manageMessages";

const MINUTES = ["10", "15", "20", "30"] as const;
type Minutes = (typeof MINUTES)[number];

/**
 * 当日の遅刻の連絡。時間を選択した後、ボタンを押した時点で店舗へ送信する。
 *
 * #2236 【設計】送信した連絡は取り消せない。押し間違いがそのまま店舗へ伝わらないように、選択と送信を分ける。
 * 送信した後も、別の時間を選択して送り直せる。
 */
export function LateForm({ token, booking, onSent }: { token: string; booking: GuestReservation; onSent: () => void }) {
	const t = useT(manageMessages);
	const common = useGuestT();
	const call = useGuestApi();
	const sent = booking.lateMinutes ?? null;
	/** 選択しただけで、まだ送信していない時間 */
	const [chosen, setChosen] = useState<Minutes | null>(null);
	const [isBusy, setIsBusy] = useState(false);
	const [problem, setProblem] = useState<unknown>(null);
	const send = async (minutes: number) => {
		setIsBusy(true);
		setProblem(null);
		try {
			await call(tokenPathOf(token, "/late"), { method: "POST", body: { minutes } });
			setChosen(null);
			onSent();
		} catch (error) {
			setProblem(error);
		} finally {
			setIsBusy(false);
		}
	};
	return (
		<Block title={t("late")}>
			<p aria-live="polite" className="text-note text-ink-2">
				{sent ? t("lateSent", { n: sent }) : t("lateChoose")}
			</p>
			<ChipGroup
				label={t("late")}
				options={MINUTES.map((minutes) => ({ value: minutes, label: t("lateMinutes", { n: minutes }) }))}
				value={chosen ?? MINUTES.find((minutes) => Number(minutes) === sent) ?? null}
				onChange={setChosen}
				className="grid grid-cols-4 *:px-1!"
			/>
			{chosen !== null && Number(chosen) !== sent && (
				<Button isFullWidth isBusy={isBusy} onClick={() => void send(Number(chosen))}>
					{t("lateSend", { n: chosen })}
				</Button>
			)}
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
