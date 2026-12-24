import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import type { ApiErrorCode } from "@shared/contracts/errors";
import { apiFetch, isApiError, storePath, type ApiRequest } from "../../lib/api";
import { useT, type Translate } from "../../lib/i18n";
import { failureMessages, failures } from "./messages";

/** 店の登録と設定の読み取り。鍵は店と道。書いたあとは店ごとまとめて読み直す（営業時間を直すと、公開の条件も受付も変わる） */
export function useSettingsQuery<T>(
	storeId: string,
	rest: string,
	options: {
		isEnabled?: boolean;
		query?: ApiRequest["query"];
		refetchMs?: number;
		/** 範囲や絞り込みを変えた間、前の答えを出しておく */
		keepsPrevious?: boolean;
	} = {},
) {
	return useQuery({
		queryKey: ["store-settings", storeId, rest, options.query ?? null],
		enabled: options.isEnabled ?? true,
		refetchInterval: options.refetchMs,
		placeholderData: options.keepsPrevious ? keepPreviousData : undefined,
		// 切れている間は «読み込み中» のまま止めず、すぐ失敗させて «つながっていません» を見せる
		networkMode: "always",
		refetchOnReconnect: true,
		queryFn: ({ signal }) => apiFetch<T>(storePath(storeId, rest), { query: options.query, signal }),
	});
}

type FailureKey = keyof (typeof failureMessages)["ja"];
/** 断られた理由の文。確かめの窓を本人が閉じただけなら null（失敗として見せない） */
export function failureText(error: unknown, t: Translate<FailureKey>): string | null {
	if (!isApiError(error)) return t("unknown");
	if (error.kind === "aborted") return null;
	if (error.code === "SECOND_FACTOR_REQUIRED" || error.code === "SECOND_FACTOR_SETUP_REQUIRED")
		return t("factorNeeded");
	const known = failures[error.code as ApiErrorCode];
	if (known) return known;
	if (error.kind === "offline") return t("offline");
	if (error.kind === "session_expired") return t("expired");
	if (error.kind === "rate_limited") return t("rateLimited");
	return ["server", "timeout", "maintenance"].includes(error.kind) ? t("server") : t("unknown");
}

export type Sent<T> =
	| { ok: true; data: T }
	| { ok: false; error: string | null; code: string | null; details: Readonly<Record<string, unknown>> };

type SendOptions = Pick<ApiRequest, "timeoutMs"> & {
	/** 見るだけの問い合わせ（下見・影響の確かめ）。一覧を読み直さない */
	isReadOnly?: boolean;
};

/** 書き込み。通っても断られても読み直す（ほかの人が直していたときに、古い中身を残さない） */
export function useSettingsSend() {
	const t = useT(failureMessages);
	const client = useQueryClient();
	const [isBusy, setIsBusy] = useState(false);
	const sendTo = useCallback(
		async <T = void>(
			method: NonNullable<ApiRequest["method"]>,
			path: string,
			body?: unknown,
			{ isReadOnly, ...options }: SendOptions = {},
		): Promise<Sent<T>> => {
			const refresh = () => {
				if (!isReadOnly) void client.invalidateQueries({ queryKey: ["store-settings"] });
			};
			setIsBusy(true);
			try {
				const data = await apiFetch<T>(path, { method, body, ...options });
				refresh();
				return { ok: true, data };
			} catch (error) {
				if (isApiError(error) && ["not_found", "conflict"].includes(error.kind)) refresh();
				const details = isApiError(error) && error.details && typeof error.details === "object" ? error.details : {};
				return {
					ok: false,
					error: failureText(error, t),
					code: isApiError(error) ? error.code : null,
					details: details as Record<string, unknown>,
				};
			} finally {
				setIsBusy(false);
			}
		},
		[client, t],
	);
	return { sendTo, isBusy };
}
export function useStoreSend(storeId: string) {
	const { sendTo, isBusy } = useSettingsSend();
	const send = useCallback(
		<T = void>(method: NonNullable<ApiRequest["method"]>, rest: string, body?: unknown, options?: SendOptions) =>
			sendTo<T>(method, storePath(storeId, rest), body, options),
		[sendTo, storeId],
	);
	return { send, isBusy };
}
