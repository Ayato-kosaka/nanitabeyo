import type { Reservation } from "@shared/domain/ledger/types";
import { useCallback } from "react";
import { useT } from "../../lib/i18n";
import { ledgerMessages } from "./messages";

/** «五十嵐 千恵子 様»。名前が無いときは «お名前なし»（様を付けない） */
export function useGuestLabel(): (reservation: Pick<Reservation, "guestName">) => string {
	const t = useT(ledgerMessages);
	return useCallback(({ guestName }) => (guestName ? t("nameSuffix", { name: guestName }) : t("noName")), [t]);
}
