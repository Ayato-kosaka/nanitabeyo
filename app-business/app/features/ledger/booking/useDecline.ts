import type { Slot } from "@shared/domain/availability";
import { useState } from "react";
import { useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { useDeclined, useSyncStatus } from "../../../offline";
import { showToast } from "../../../ui";
import { bookingMessages } from "./messages";

/** 画面が答えを出した条件。入力の途中の値ではなく、いま表示している答えの日・時刻・人数 */
export type Asked = { date: string; minute: number; partySize: number };

/**
 * #2303 受けられなかったご希望を、お断りとして記録する。
 *
 * 【設計】
 * - 人数と時刻は、登録画面で確認した内容をそのまま使う。電話を切った後に入力し直させると、記録されない
 * - 近い時刻を案内してから断られることがあるので、受けられる時刻に選択し直した後も、最後に受けられなかった時刻を残す
 * - 受付の経路（電話・店頭）は入力欄が無く、分からない。«電話» と決めずに、店舗で入力したもの（staff）として残す
 * - 記録した後も登録画面は閉じない。id は新しい予約に付ける ID と同じ値なので、同じ画面で別の時刻に登録できれば、
 *   サーバーがこの記録を «その後に予約できた組» に数える。閉じて開き直すと、別の組として数える
 */
export function useDecline({
	id,
	asked,
	slots,
	isPlaced,
}: {
	id: string;
	asked: Asked | null;
	slots: readonly Slot[];
	/** 表示している時刻に席を用意できるか */
	isPlaced: boolean;
}) {
	const t = useT(bookingMessages);
	const port = useDeclined();
	const { requireOperator } = useStore();
	const { connection } = useSyncStatus();
	const [isBusy, setIsBusy] = useState(false);
	const [failure, setFailure] = useState<"declineFailed" | "declineUndoFailed" | null>(null);
	const [recorded, setRecorded] = useState<(Asked & { isFull: boolean }) | null>(null);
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

	const send = async (work: () => Promise<void>, failed: NonNullable<typeof failure>) => {
		if (!(await requireOperator())) return;
		setIsBusy(true);
		setFailure(null);
		try {
			await work();
		} catch {
			// 通知は閉じるまで残るため、再度押して成功した後の表示と食い違う。ボタンの横に示し、次の操作で消す
			setFailure(failed);
		} finally {
			setIsBusy(false);
		}
	};
	const record = () =>
		target &&
		send(async () => {
			const { isFull } = await port.record({ id, ...target, source: "staff" });
			setRecorded({ ...target, isFull });
		}, "declineFailed");
	const cancel = () =>
		send(async () => {
			await port.cancel(id);
			setRecorded(null);
			showToast({ message: t("declineUndone") });
		}, "declineUndoFailed");
	return {
		target,
		recorded,
		isBusy,
		failure,
		disabledReason: connection === "online" ? null : t("declineOffline"),
		record,
		cancel,
	};
}
