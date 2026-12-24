import type { CampaignDetail, CampaignList } from "@shared/contracts/ads";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { apiFetch, isApiError, storePath } from "../../lib/api";
import { useT } from "../../lib/i18n";
import { useStore } from "../../lib/store";
import { showToast } from "../../ui";
import { adsMessages } from "./messages";

const KEY = "ads";
// 切れている間は «読み込み中» のまま止めず、すぐ失敗させて «接続されていません» を見せる
const always = { networkMode: "always", refetchOnReconnect: true } as const;

export function useCampaigns() {
	const { store } = useStore();
	return useQuery({
		...always,
		queryKey: [KEY, store.id, "list"],
		queryFn: ({ signal }) => apiFetch<CampaignList>(storePath(store.id, "/ads"), { signal }),
	});
}

export function useCampaign(id: string) {
	const { store } = useStore();
	return useQuery({
		...always,
		queryKey: [KEY, store.id, "detail", id],
		queryFn: ({ signal }) => apiFetch<CampaignDetail>(storePath(store.id, `/ads/${id}`), { signal }),
	});
}

type FailureKey =
	| "offline"
	| "server"
	| "denied"
	| "edited"
	| "overlaps"
	| "periodPassed"
	| "periodInvalid"
	| "moneyOffTitle"
	| "unknown";
const BY_CODE: Partial<Record<string, FailureKey>> = {
	EDITED_BY_OTHERS: "edited",
	CAMPAIGN_NOT_IN_STATE: "edited",
	CAMPAIGN_OVERLAPS: "overlaps",
	CAMPAIGN_PERIOD_PASSED: "periodPassed",
	CAMPAIGN_PERIOD_INVALID: "periodInvalid",
	NOT_CONFIGURED: "moneyOffTitle",
	NOT_FOUND: "edited",
};
const BY_KIND: Partial<Record<string, FailureKey>> = {
	offline: "offline",
	timeout: "server",
	server: "server",
	maintenance: "server",
	forbidden: "denied",
};

/** 作成・変更・状態の操作。通っても断られても読み直す（古い状態のボタンを残さない） */
export function useCampaignWrite() {
	const { store, requireOperator } = useStore();
	const client = useQueryClient();
	const t = useT(adsMessages);
	const [isBusy, setIsBusy] = useState(false);
	const send = async (method: "POST" | "PUT", rest: string, body: object): Promise<CampaignDetail | null> => {
		if (!(await requireOperator())) return null;
		setIsBusy(true);
		try {
			return await apiFetch<CampaignDetail>(storePath(store.id, `/ads${rest}`), { method, body });
		} catch (error) {
			const isCancelled =
				isApiError(error) && (error.kind === "aborted" || (error.code ?? "").startsWith("SECOND_FACTOR"));
			if (!isCancelled) {
				const key = isApiError(error) ? (BY_CODE[error.code ?? ""] ?? BY_KIND[error.kind] ?? "unknown") : "unknown";
				showToast({ message: t(key), tone: "failed" });
			}
			return null;
		} finally {
			await client.invalidateQueries({ queryKey: [KEY, store.id] });
			setIsBusy(false);
		}
	};
	return { send, isBusy };
}
