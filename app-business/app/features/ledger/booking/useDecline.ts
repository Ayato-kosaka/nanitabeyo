import type { Slot } from "@shared/domain/availability";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatMinute } from "../../../lib/time";
import { useDeclined, useSyncStatus } from "../../../offline";
import { showToast } from "../../../ui";
import { ledgerMessages } from "../messages";
import { bookingMessages } from "./messages";

/** 画面が答えを出した条件。入力の途中の値ではなく、いま表示している答えの日・時刻・人数 */
export type Asked = { date: string; minute: number; partySize: number };

/**
 * #2303 受けられなかったご希望を、お断りとして記録する。
 *
 * 【設計】
 * - 人数と時刻は、登録画面で確認した内容をそのまま使う。電話を切った後に入力し直させると、記録されない
 * - 近い時刻を案内してから断られることがあるので、受けられる時刻に選択し直した後も、最後に受けられなかった時刻を残す
 * - id は登録画面を開くたびに 1 つ。同じ画面で記録し直しても、届いたか分からずに送り直しても、1 件のまま
 */
export function useDecline({
	id,
	asked,
	slots,
	isPlaced,
	onDeclined,
}: {
	id: string;
	asked: Asked | null;
	slots: readonly Slot[];
	/** 表示している時刻に席を用意できるか */
	isPlaced: boolean;
	onDeclined: (date: string) => void;
}) {
	const t = useT(bookingMessages);
	const shared = useT(ledgerMessages);
	const port = useDeclined();
	const { requireOperator } = useStore();
	const { connection } = useSyncStatus();
	const [isBusy, setIsBusy] = useState(false);
	const [wished, setWished] = useState<Pick<Asked, "date" | "minute"> | null>(null);
	if (asked && !isPlaced && (wished?.date !== asked.date || wished.minute !== asked.minute)) {
		setWished({ date: asked.date, minute: asked.minute });
	}
	const isStillShort =
		wished?.date === asked?.date && slots.some((slot) => slot.minute === wished?.minute && !slot.isAvailable);
	const target: Asked | null = !asked
		? null
		: !isPlaced
			? asked
			: isStillShort
				? { ...asked, minute: wished!.minute }
				: null;

	const undo = async () => {
		if (!(await requireOperator())) return;
		try {
			await port.cancel(id);
			showToast({ message: t("declineUndone") });
		} catch {
			showToast({
				message: t("declineUndoFailed"),
				tone: "failed",
				action: { label: t("declineUndoRetry"), onPress: () => void undo() },
			});
		}
	};
	const record = async () => {
		if (!target || !(await requireOperator())) return;
		setIsBusy(true);
		try {
			const { isFull } = await port.record({ id, ...target, source: "phone" });
			showToast({
				message: t(isFull ? "declined" : "declinedOther", {
					time: formatMinute(target.minute),
					n: target.partySize,
				}),
				action: { label: shared("undo"), onPress: () => void undo() },
			});
			onDeclined(target.date);
		} catch {
			showToast({ message: t("declineFailed"), tone: "failed" });
		} finally {
			setIsBusy(false);
		}
	};
	return { target, isBusy, disabledReason: connection === "online" ? null : t("declineOffline"), record };
}
