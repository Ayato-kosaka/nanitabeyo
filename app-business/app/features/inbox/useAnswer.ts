import type { InboxReservation } from "@shared/contracts/inbox";
import type { ReservationAction } from "@shared/domain/reservationStatus";
import { useState } from "react";
import { useT } from "../../lib/i18n";
import { useLedger } from "../../offline";
import { tableNames, useGuestLabel, useLedgerActions } from "../ledger";
import { inboxMessages } from "./messages";

/** 承認待ちの予約に回答する。受付管理とホームで同じ操作を使う */
export function useAnswer(date: string) {
	const t = useT(inboxMessages);
	const ledger = useLedger();
	const guestLabel = useGuestLabel();
	const { run } = useLedgerActions(date);
	const [isAnswering, setIsAnswering] = useState(false);
	const answer = async (
		row: Pick<InboxReservation, "id" | "lockNo" | "guestName">,
		action: Extract<ReservationAction, "confirm" | "decline">,
	) => {
		setIsAnswering(true);
		// ほかの日の予約は、その日の台帳を読んでから判定する（卓が残っているかを手元でも確かめるため）
		await ledger.load(date);
		const lockNo = ledger.read(date).state?.reservations[row.id]?.lockNo ?? row.lockNo;
		await run(
			{ type: "reservation.action", id: row.id, action, base: { lockNo } },
			{
				done: (after) => {
					const tables = tableNames(
						after,
						(after.seats[row.id] ?? []).map((seat) => seat.tableId),
					);
					const name = guestLabel(row);
					return action === "decline"
						? t("declined", { name })
						: [t("accepted", { name }), tables].filter(Boolean).join(" ");
				},
			},
		);
		setIsAnswering(false);
	};
	return { answer, isAnswering };
}
