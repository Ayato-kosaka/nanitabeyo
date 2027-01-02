import type { Reservation } from "@shared/domain/ledger/types";
import { useCallback } from "react";
import { useT } from "../../lib/i18n";
import { ledgerMessages } from "./messages";

/** «五十嵐 千恵子 様»。名前が無いときは、ウォークインなら «ウォークインのお客様»、予約なら «お名前なし»（様を付けない） */
export function useGuestLabel(): (
	reservation: Pick<Reservation, "guestName"> & Partial<Pick<Reservation, "source">>,
) => string {
	const t = useT(ledgerMessages);
	return useCallback(
		({ guestName, source }) =>
			guestName ? t("nameSuffix", { name: guestName }) : t(source === "walk_in" ? "walkInGuest" : "noName"),
		[t],
	);
}
