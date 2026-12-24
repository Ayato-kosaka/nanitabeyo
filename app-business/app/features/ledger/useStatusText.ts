import type { LedgerSettings, Reservation } from "@shared/domain/ledger/types";
import { useCallback } from "react";
import { useT } from "../../lib/i18n";
import { ledgerMessages } from "./messages";
import { statusMessages, visualStatusOf } from "./statusStyle";

/** 状態の言葉。«20分遅れの連絡» をもらっている予約は、来店前ではなくそちらを言う */
export function useStatusText(): (row: Reservation, nowMs: number, settings: LedgerSettings) => string {
	const t = useT(ledgerMessages);
	const statusText = useT(statusMessages);
	return useCallback(
		(row, nowMs, settings) => {
			const { status, lateMinutes } = visualStatusOf(row, nowMs, settings);
			return row.lateMinutes && status === "confirmed"
				? t("lateNotice", { n: row.lateMinutes })
				: statusText(status, { n: lateMinutes });
		},
		[t, statusText],
	);
}
