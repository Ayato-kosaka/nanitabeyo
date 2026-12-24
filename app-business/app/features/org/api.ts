import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import type { ApiErrorCode } from "@shared/contracts/errors";
import type { InvitationSummary, MemberSummary, StoreGroupSummary, StoreToday } from "@shared/contracts/identity";
import { apiFetch, isApiError, type ApiRequest } from "../../lib/api";
import { useT, type Translate } from "../../lib/i18n";
import { failureMessages, failures } from "./messages";

export const orgPath = (organizationId: string, rest = "") =>
	`/v1/business/organizations/${encodeURIComponent(organizationId)}${rest}`;

/** 人・役割・端末の読み取り。鍵は道そのもの。書いたあとは «people» をまとめて読み直す（役割を変えると一覧も数も変わる） */
export function usePeopleQuery<T>(path: string, options: { isEnabled?: boolean; refetchMs?: number } = {}) {
	return useQuery({
		queryKey: ["people", path],
		enabled: options.isEnabled ?? true,
		refetchInterval: options.refetchMs,
		// 既定では、切れている間は読みに行かずに «読み込み中» のまま止まる。すぐ失敗させて «つながっていません» を見せる
		networkMode: "always",
		refetchOnReconnect: true,
		queryFn: ({ signal }) => apiFetch<T>(path, { signal }),
	});
}
/** base は会社の口か店の口。どちらも同じ形で返る */
export const useMembers = (base: string) => usePeopleQuery<MemberSummary[]>(`${base}/members`);
export const useInvitations = (base: string, isEnabled = true) =>
	usePeopleQuery<InvitationSummary[]>(`${base}/invitations`, { isEnabled });
export const useStoreGroups = (organizationId: string) =>
	usePeopleQuery<StoreGroupSummary[]>(orgPath(organizationId, "/store-groups"));
export const useStoresToday = (isEnabled = true) =>
	usePeopleQuery<StoreToday[]>("/v1/business/me/stores-today", { isEnabled, refetchMs: 60_000 });

type FailureKey = keyof (typeof failureMessages)["ja"];
/** 断られた理由の文。本人が確かめの窓を閉じただけなら null（失敗として見せない） */
export function failureText(error: unknown, t: Translate<FailureKey>): string | null {
	if (!isApiError(error)) return t("unknown");
	if (error.kind === "aborted" || error.code === "SECOND_FACTOR_REQUIRED") return null;
	if (error.code === "SECOND_FACTOR_SETUP_REQUIRED") return null;
	const known = failures[error.code as ApiErrorCode];
	if (known) return known;
	if (error.kind === "offline") return t("offline");
	if (error.kind === "session_expired") return t("expired");
	if (error.kind === "rate_limited") return t("rateLimited");
	return ["server", "timeout", "maintenance"].includes(error.kind) ? t("server") : t("unknown");
}

export type Outcome<T> = { ok: true; data: T } | { ok: false; error: string | null; code: string | null };

/** 書き込み。通っても断られても一覧を読み直す（«もう外れています» のときに古い一覧を残さない） */
export function useSend() {
	const t = useT(failureMessages);
	const client = useQueryClient();
	const [isBusy, setIsBusy] = useState(false);
	const send = useCallback(
		async <T = void>(method: NonNullable<ApiRequest["method"]>, path: string, body?: object): Promise<Outcome<T>> => {
			setIsBusy(true);
			try {
				const data = await apiFetch<T>(path, { method, body });
				void client.invalidateQueries({ queryKey: ["people"] });
				return { ok: true, data };
			} catch (error) {
				if (isApiError(error) && ["not_found", "conflict"].includes(error.kind)) {
					void client.invalidateQueries({ queryKey: ["people"] });
				}
				return { ok: false, error: failureText(error, t), code: isApiError(error) ? error.code : null };
			} finally {
				setIsBusy(false);
			}
		},
		[client, t],
	);
	return { send, isBusy };
}
