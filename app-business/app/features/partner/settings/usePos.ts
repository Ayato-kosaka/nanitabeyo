import type { PosConnectionOverview } from "@shared/contracts/posConnection";
import { useCallback } from "react";
import { useLocale, useT } from "../../../lib/i18n";
import { useStore } from "../../../lib/store";
import { formatMoment } from "../../../lib/time";
import { useToday } from "../../../offline";
import { showToast } from "../../../ui";
import { useRead, useSend } from "../../guests/request";
import { posMessages } from "./messages";

const REFRESH_MS = 15_000;
export const POS_PATH = "/pos-connection";

export function usePosOverview() {
	const { isDemo } = useStore();
	return useRead<PosConnectionOverview>("channels", POS_PATH, { refetchMs: REFRESH_MS, isEnabled: !isDemo });
}
export const usePosSend = () => useSend("channels");

export function useMoment() {
	const { store } = useStore();
	const today = useToday();
	const locale = useLocale();
	return useCallback((ms: number) => formatMoment(ms, today, store, locale), [store, today, locale]);
}

export function useCopy() {
	const t = useT(posMessages);
	return useCallback(
		(text: string) =>
			navigator.clipboard.writeText(text).then(
				() => showToast({ message: t("copied") }),
				() => showToast({ message: t("copyFailed"), tone: "failed" }),
			),
		[t],
	);
}
