import { useCallback } from "react";
import { useT } from "../../lib/i18n";
import { showToast } from "../../ui";
import { commonMessages } from "./messages";

export function useCopy() {
	const t = useT(commonMessages);
	return useCallback(
		async (text: string) => {
			try {
				await navigator.clipboard.writeText(text);
				showToast({ message: t("copied") });
			} catch {
				showToast({ message: t("copyFailed"), tone: "failed" });
			}
		},
		[t],
	);
}
