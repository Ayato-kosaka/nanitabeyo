import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import type {
	RateVoiceCallInput,
	VoiceCall,
	VoiceCallList,
	VoiceLiveTicket,
	VoiceSettings,
	VoiceSettingsInput,
	VoiceTranscript,
	VoiceTrialSetup,
	VoiceTurnInput,
} from "@shared/contracts/voice";
import type { VoiceOutcome } from "@shared/domain/voice/types";
import { apiFetch, storePath } from "../../lib/api";

const keyOf = (storeId: string) => ["voice", storeId] as const;
const pathOf = (storeId: string, rest: string) => storePath(storeId, `/voice${rest}`);
/** 切れている間は、読み込み中のまま止めずに «つながっていません» を見せる */
const always = { networkMode: "always" } as const;

export const useVoiceSettings = (storeId: string) =>
	useQuery({
		...always,
		queryKey: [...keyOf(storeId), "settings"],
		queryFn: ({ signal }) => apiFetch<VoiceSettings>(pathOf(storeId, "/settings"), { signal }),
	});

export const useTrialSetup = (storeId: string) =>
	useQuery({
		...always,
		queryKey: [...keyOf(storeId), "trial"],
		queryFn: ({ signal }) => apiFetch<VoiceTrialSetup>(pathOf(storeId, "/trial"), { signal }),
	});

export const useVoiceCalls = (storeId: string, outcomes: readonly VoiceOutcome[], needsCheck: boolean) =>
	useInfiniteQuery({
		...always,
		queryKey: [...keyOf(storeId), "calls", outcomes, needsCheck],
		initialPageParam: null as string | null,
		queryFn: ({ signal, pageParam }) =>
			apiFetch<VoiceCallList>(pathOf(storeId, "/calls"), {
				signal,
				query: { cursor: pageParam, limit: 30, outcome: outcomes.join(",") || null, needsCheck: needsCheck || null },
			}),
		getNextPageParam: (page) => page.nextCursor,
	});

export const useVoiceCall = (storeId: string, callId: string) =>
	useQuery({
		...always,
		queryKey: [...keyOf(storeId), "call", callId],
		queryFn: () => voiceApi(storeId).read(callId),
	});

/** 書いたあとに、一覧・詳細・設定を読み直す */
export function useRefreshVoice(storeId: string) {
	const client = useQueryClient();
	return () => client.invalidateQueries({ queryKey: keyOf(storeId) });
}

export const voiceApi = (storeId: string) => {
	const call = (rest = "") => pathOf(storeId, `/calls${rest}`);
	return {
		save: (body: VoiceSettingsInput) => apiFetch<VoiceSettings>(pathOf(storeId, "/settings"), { method: "PUT", body }),
		startLive: (id: string, callerPhoneE164: string | null) =>
			apiFetch<VoiceLiveTicket>(pathOf(storeId, "/live-calls"), { method: "POST", body: { id, callerPhoneE164 } }),
		transcript: (id: string) => apiFetch<VoiceTranscript>(call(`/${id}/transcript`)),
		read: (id: string) => apiFetch<VoiceCall>(call(`/${id}`)),
		start: (id: string, callerPhoneE164: string | null) =>
			apiFetch<VoiceCall>(call(), { method: "POST", body: { id, callerPhoneE164 } }),
		say: (id: string, body: VoiceTurnInput) =>
			apiFetch<VoiceCall>(call(`/${id}/turns`), { method: "POST", body, timeoutMs: 30_000 }),
		end: (id: string) => apiFetch<VoiceCall>(call(`/${id}/end`), { method: "POST" }),
		rate: (id: string, body: RateVoiceCallInput) => apiFetch<VoiceCall>(call(`/${id}/rating`), { method: "PUT", body }),
	};
};
export type VoiceApi = ReturnType<typeof voiceApi>;
