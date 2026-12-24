import { useState } from "react";
import { showToast } from "../../../ui";
import { useSettingsSend } from "../../store-setup/api";

/** 運営の書き込み。書き込みの後は、店舗の申請と同じクエリの無効化で読み直す（store-setup/api.ts） */
export const opsAdsKey = (...rest: readonly (string | undefined)[]) => ["store-settings", "ops", "ads", ...rest];

export function useOpsAdsSend(texts: Readonly<Record<string, string>> = {}) {
	const { sendTo, isBusy } = useSettingsSend();
	const [error, setError] = useState<string | null>(null);
	const send = async (path: string, body: object, done: string): Promise<boolean> => {
		setError(null);
		const result = await sendTo("POST", `/v1/admin/ads${path}`, body);
		if (result.ok) showToast({ message: done });
		else setError(texts[result.code ?? ""] ?? result.error);
		return result.ok;
	};
	return { send, isBusy, error };
}
